pragma solidity ^0.8.24;

import { FHE, euint32, ebool } from "@fhevm/solidity/lib/FHE.sol";
import { SepoliaConfig } from "@fhevm/solidity/config/ZamaConfig.sol";

contract MidiFHE is SepoliaConfig {
    using FHE for euint32;
    using FHE for ebool;

    error NotOwner();
    error NotProvider();
    error Paused();
    error CooldownActive();
    error BatchClosed();
    error BatchNotClosed();
    error InvalidBatchId();
    error InvalidNoteData();
    error ReplayDetected();
    error StateMismatch();
    error InvalidDecryptionProof();
    error MaxNotesExceeded();
    error NoteIndexOutOfRange();

    event ProviderAdded(address indexed provider);
    event ProviderRemoved(address indexed provider);
    event CooldownSet(uint256 cooldownSeconds);
    event BatchOpened(uint256 indexed batchId);
    event BatchClosed(uint256 indexed batchId);
    event NoteSubmitted(address indexed provider, uint256 indexed batchId, uint256 noteIndex);
    event DecryptionRequested(uint256 indexed requestId, uint256 indexed batchId);
    event DecryptionCompleted(uint256 indexed requestId, uint256 indexed batchId, uint256[] decryptedNotes);
    event Paused(address account);
    event Unpaused(address account);

    struct DecryptionContext {
        uint256 batchId;
        bytes32 stateHash;
        bool processed;
    }

    struct Batch {
        bool isOpen;
        uint256 noteCount;
        euint32[] encryptedNotes; // Stores FHE-encrypted MIDI note values
    }

    mapping(address => bool) public isProvider;
    mapping(uint256 => Batch) public batches;
    mapping(uint256 => DecryptionContext) public decryptionContexts;
    mapping(address => uint256) public lastSubmissionTime;
    mapping(address => uint256) public lastDecryptionRequestTime;

    address public owner;
    uint256 public cooldownSeconds = 30; // Default cooldown: 30 seconds
    uint256 public currentBatchId = 0;
    bool public paused = false;

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    modifier onlyProvider() {
        if (!isProvider[msg.sender]) revert NotProvider();
        _;
    }

    modifier whenNotPaused() {
        if (paused) revert Paused();
        _;
    }

    modifier respectCooldown(address _user, mapping(address => uint256) storage _lastActionTime) {
        if (block.timestamp < _lastActionTime[_user] + cooldownSeconds) {
            revert CooldownActive();
        }
        _;
    }

    constructor() {
        owner = msg.sender;
    }

    function addProvider(address _provider) external onlyOwner {
        isProvider[_provider] = true;
        emit ProviderAdded(_provider);
    }

    function removeProvider(address _provider) external onlyOwner {
        isProvider[_provider] = false;
        emit ProviderRemoved(_provider);
    }

    function setCooldown(uint256 _cooldownSeconds) external onlyOwner {
        cooldownSeconds = _cooldownSeconds;
        emit CooldownSet(_cooldownSeconds);
    }

    function pause() external onlyOwner {
        paused = true;
        emit Paused(msg.sender);
    }

    function unpause() external onlyOwner {
        paused = false;
        emit Unpaused(msg.sender);
    }

    function openBatch() external onlyOwner whenNotPaused {
        currentBatchId++;
        batches[currentBatchId].isOpen = true;
        batches[currentBatchId].noteCount = 0;
        emit BatchOpened(currentBatchId);
    }

    function closeBatch() external onlyOwner whenNotPaused {
        if (!batches[currentBatchId].isOpen) revert BatchClosed();
        batches[currentBatchId].isOpen = false;
        emit BatchClosed(currentBatchId);
    }

    function submitNote(uint256 _batchId, euint32 _encryptedNote)
        external
        onlyProvider
        whenNotPaused
        respectCooldown(msg.sender, lastSubmissionTime)
    {
        if (_batchId != currentBatchId) revert InvalidBatchId();
        if (!batches[_batchId].isOpen) revert BatchClosed();
        if (!_encryptedNote.isInitialized()) revert InvalidNoteData();

        uint256 newNoteCount = batches[_batchId].noteCount + 1;
        // Example limit: max 100 notes per batch
        if (newNoteCount > 100) revert MaxNotesExceeded();

        batches[_batchId].encryptedNotes.push(_encryptedNote);
        batches[_batchId].noteCount = newNoteCount;
        lastSubmissionTime[msg.sender] = block.timestamp;
        emit NoteSubmitted(msg.sender, _batchId, newNoteCount - 1);
    }

    function requestBatchDecryption(uint256 _batchId)
        external
        onlyProvider
        whenNotPaused
        respectCooldown(msg.sender, lastDecryptionRequestTime)
    {
        if (_batchId != currentBatchId) revert InvalidBatchId(); // Only decrypt the current batch
        if (batches[_batchId].isOpen) revert BatchNotClosed(); // Batch must be closed

        euint32[] storage encryptedNotes = batches[_batchId].encryptedNotes;
        uint256 numNotes = encryptedNotes.length;

        bytes32[] memory cts = new bytes32[](numNotes);
        for (uint i = 0; i < numNotes; i++) {
            cts[i] = encryptedNotes[i].toBytes32();
        }

        bytes32 stateHash = keccak256(abi.encode(cts, address(this)));
        uint256 requestId = FHE.requestDecryption(cts, this.myCallback.selector);

        decryptionContexts[requestId] = DecryptionContext({
            batchId: _batchId,
            stateHash: stateHash,
            processed: false
        });

        lastDecryptionRequestTime[msg.sender] = block.timestamp;
        emit DecryptionRequested(requestId, _batchId);
    }

    function myCallback(uint256 requestId, bytes memory cleartexts, bytes memory proof) public {
        if (decryptionContexts[requestId].processed) revert ReplayDetected();
        // Security: Replay protection ensures a callback for a given requestId is only processed once.

        DecryptionContext memory context = decryptionContexts[requestId];
        uint256 batchId = context.batchId;

        euint32[] storage encryptedNotes = batches[batchId].encryptedNotes;
        uint256 numNotes = encryptedNotes.length;

        // Security: Rebuild ciphertexts from current storage to ensure state consistency.
        // This verifies that the data being decrypted hasn't changed since the request.
        bytes32[] memory currentCts = new bytes32[](numNotes);
        for (uint i = 0; i < numNotes; i++) {
            currentCts[i] = encryptedNotes[i].toBytes32();
        }
        bytes32 currentStateHash = keccak256(abi.encode(currentCts, address(this)));

        if (currentStateHash != context.stateHash) revert StateMismatch();

        if (!FHE.checkSignatures(requestId, cleartexts, proof)) revert InvalidDecryptionProof();

        uint256[] memory decryptedNotes = new uint256[](numNotes);
        for (uint i = 0; i < numNotes; i++) {
            decryptedNotes[i] = abi.decode(cleartexts, (uint256[]))[i]; // Assumes cleartexts is abi.encodePacked(uint256[])
        }

        decryptionContexts[requestId].processed = true;
        emit DecryptionCompleted(requestId, batchId, decryptedNotes);
    }

    function _hashCiphertexts(euint32[] memory _notes) internal pure returns (bytes32) {
        bytes32[] memory cts = new bytes32[](_notes.length);
        for (uint i = 0; i < _notes.length; i++) {
            cts[i] = _notes[i].toBytes32();
        }
        return keccak256(abi.encode(cts, address(this)));
    }

    function _initIfNeeded(euint32 _val) internal view returns (euint32) {
        if (!_val.isInitialized()) {
            return FHE.asEuint32(0);
        }
        return _val;
    }

    function _requireInitialized(euint32 _val) internal view {
        if (!_val.isInitialized()) {
            revert InvalidNoteData();
        }
    }
}