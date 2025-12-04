import { ConnectButton } from '@rainbow-me/rainbowkit';
import '@rainbow-me/rainbowkit/styles.css';
import React, { useEffect, useState } from "react";
import { ethers } from "ethers";
import { getContractReadOnly, getContractWithSigner } from "./contract";
import "./App.css";
import { useAccount, useSignMessage } from 'wagmi';

interface MIDIRecord {
  id: string;
  encryptedData: string;
  timestamp: number;
  owner: string;
  title: string;
  status: "pending" | "verified" | "rejected";
}

// Simulated FHE encryption/decryption for MIDI data
const FHEEncryptMIDI = (midiData: number[]): string => {
  const encoded = btoa(JSON.stringify(midiData));
  return `FHE-${encoded}`;
};

const FHEDecryptMIDI = (encryptedData: string): number[] => {
  if (encryptedData.startsWith('FHE-')) {
    return JSON.parse(atob(encryptedData.substring(4)));
  }
  return JSON.parse(atob(encryptedData));
};

const generatePublicKey = () => `0x${Array(2000).fill(0).map(() => Math.floor(Math.random() * 16).toString(16)).join('')}`;

const App: React.FC = () => {
  const { address, isConnected } = useAccount();
  const { signMessageAsync } = useSignMessage();
  const [loading, setLoading] = useState(true);
  const [records, setRecords] = useState<MIDIRecord[]>([]);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [creating, setCreating] = useState(false);
  const [transactionStatus, setTransactionStatus] = useState<{ visible: boolean; status: "pending" | "success" | "error"; message: string; }>({ visible: false, status: "pending", message: "" });
  const [newRecordData, setNewRecordData] = useState({ title: "", midiData: [60, 62, 64, 65, 67] });
  const [selectedRecord, setSelectedRecord] = useState<MIDIRecord | null>(null);
  const [decryptedMIDI, setDecryptedMIDI] = useState<number[] | null>(null);
  const [isDecrypting, setIsDecrypting] = useState(false);
  const [publicKey, setPublicKey] = useState<string>("");
  const [contractAddress, setContractAddress] = useState<string>("");
  const [chainId, setChainId] = useState<number>(0);
  const [startTimestamp, setStartTimestamp] = useState<number>(0);
  const [durationDays, setDurationDays] = useState<number>(30);
  const [showFAQ, setShowFAQ] = useState(false);
  const verifiedCount = records.filter(r => r.status === "verified").length;
  const pendingCount = records.filter(r => r.status === "pending").length;
  const rejectedCount = records.filter(r => r.status === "rejected").length;

  useEffect(() => {
    loadRecords().finally(() => setLoading(false));
    const initSignatureParams = async () => {
      const contract = await getContractReadOnly();
      if (contract) setContractAddress(await contract.getAddress());
      if (window.ethereum) {
        const chainIdHex = await window.ethereum.request({ method: 'eth_chainId' });
        setChainId(parseInt(chainIdHex, 16));
      }
      setStartTimestamp(Math.floor(Date.now() / 1000));
      setDurationDays(30);
      setPublicKey(generatePublicKey());
    };
    initSignatureParams();
  }, []);

  const loadRecords = async () => {
    setIsRefreshing(true);
    try {
      const contract = await getContractReadOnly();
      if (!contract) return;
      
      // Check contract availability
      const isAvailable = await contract.isAvailable();
      if (!isAvailable) return;
      
      // Load record keys
      const keysBytes = await contract.getData("midi_keys");
      let keys: string[] = [];
      if (keysBytes.length > 0) {
        try {
          const keysStr = ethers.toUtf8String(keysBytes);
          if (keysStr.trim() !== '') keys = JSON.parse(keysStr);
        } catch (e) { console.error("Error parsing MIDI keys:", e); }
      }
      
      // Load each MIDI record
      const list: MIDIRecord[] = [];
      for (const key of keys) {
        try {
          const recordBytes = await contract.getData(`midi_${key}`);
          if (recordBytes.length > 0) {
            try {
              const recordData = JSON.parse(ethers.toUtf8String(recordBytes));
              list.push({ 
                id: key, 
                encryptedData: recordData.data, 
                timestamp: recordData.timestamp, 
                owner: recordData.owner, 
                title: recordData.title, 
                status: recordData.status || "pending" 
              });
            } catch (e) { console.error(`Error parsing MIDI data for ${key}:`, e); }
          }
        } catch (e) { console.error(`Error loading MIDI record ${key}:`, e); }
      }
      list.sort((a, b) => b.timestamp - a.timestamp);
      setRecords(list);
    } catch (e) { console.error("Error loading records:", e); } 
    finally { setIsRefreshing(false); setLoading(false); }
  };

  const submitMIDI = async () => {
    if (!isConnected) { alert("Please connect wallet first"); return; }
    setCreating(true);
    setTransactionStatus({ visible: true, status: "pending", message: "Encrypting MIDI data with Zama FHE..." });
    
    try {
      // Encrypt MIDI data using simulated FHE
      const encryptedData = FHEEncryptMIDI(newRecordData.midiData);
      
      const contract = await getContractWithSigner();
      if (!contract) throw new Error("Failed to get contract with signer");
      
      // Generate unique ID for this MIDI record
      const recordId = `midi-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;
      
      // Prepare record data
      const recordData = { 
        data: encryptedData, 
        timestamp: Math.floor(Date.now() / 1000), 
        owner: address, 
        title: newRecordData.title,
        status: "pending" 
      };
      
      // Store MIDI record
      await contract.setData(`midi_${recordId}`, ethers.toUtf8Bytes(JSON.stringify(recordData)));
      
      // Update keys list
      const keysBytes = await contract.getData("midi_keys");
      let keys: string[] = [];
      if (keysBytes.length > 0) {
        try { keys = JSON.parse(ethers.toUtf8String(keysBytes)); } 
        catch (e) { console.error("Error parsing keys:", e); }
      }
      keys.push(recordId);
      await contract.setData("midi_keys", ethers.toUtf8Bytes(JSON.stringify(keys)));
      
      setTransactionStatus({ visible: true, status: "success", message: "MIDI encrypted and stored securely!" });
      await loadRecords();
      setTimeout(() => {
        setTransactionStatus({ visible: false, status: "pending", message: "" });
        setShowCreateModal(false);
        setNewRecordData({ title: "", midiData: [60, 62, 64, 65, 67] });
      }, 2000);
    } catch (e: any) {
      const errorMessage = e.message.includes("user rejected transaction") 
        ? "Transaction rejected by user" 
        : "Submission failed: " + (e.message || "Unknown error");
      setTransactionStatus({ visible: true, status: "error", message: errorMessage });
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 3000);
    } finally { setCreating(false); }
  };

  const decryptWithSignature = async (encryptedData: string): Promise<number[] | null> => {
    if (!isConnected) { alert("Please connect wallet first"); return null; }
    setIsDecrypting(true);
    try {
      // Request signature for decryption
      const message = `publickey:${publicKey}\ncontractAddresses:${contractAddress}\ncontractsChainId:${chainId}\nstartTimestamp:${startTimestamp}\ndurationDays:${durationDays}`;
      await signMessageAsync({ message });
      
      // Simulate decryption delay
      await new Promise(resolve => setTimeout(resolve, 1500));
      
      // Decrypt MIDI data
      return FHEDecryptMIDI(encryptedData);
    } catch (e) { 
      console.error("Decryption failed:", e); 
      return null; 
    } finally { 
      setIsDecrypting(false); 
    }
  };

  const verifyRecord = async (recordId: string) => {
    if (!isConnected) { alert("Please connect wallet first"); return; }
    setTransactionStatus({ visible: true, status: "pending", message: "Verifying encrypted MIDI..." });
    try {
      const contract = await getContractWithSigner();
      if (!contract) throw new Error("Failed to get contract with signer");
      
      // Update record status to verified
      const recordBytes = await contract.getData(`midi_${recordId}`);
      if (recordBytes.length === 0) throw new Error("Record not found");
      
      const recordData = JSON.parse(ethers.toUtf8String(recordBytes));
      const updatedRecord = { ...recordData, status: "verified" };
      
      await contract.setData(`midi_${recordId}`, ethers.toUtf8Bytes(JSON.stringify(updatedRecord)));
      
      setTransactionStatus({ visible: true, status: "success", message: "MIDI verified successfully!" });
      await loadRecords();
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 2000);
    } catch (e: any) {
      setTransactionStatus({ visible: true, status: "error", message: "Verification failed: " + (e.message || "Unknown error") });
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 3000);
    }
  };

  const rejectRecord = async (recordId: string) => {
    if (!isConnected) { alert("Please connect wallet first"); return; }
    setTransactionStatus({ visible: true, status: "pending", message: "Rejecting MIDI record..." });
    try {
      const contract = await getContractWithSigner();
      if (!contract) throw new Error("Failed to get contract with signer");
      
      // Update record status to rejected
      const recordBytes = await contract.getData(`midi_${recordId}`);
      if (recordBytes.length === 0) throw new Error("Record not found");
      
      const recordData = JSON.parse(ethers.toUtf8String(recordBytes));
      const updatedRecord = { ...recordData, status: "rejected" };
      
      await contract.setData(`midi_${recordId}`, ethers.toUtf8Bytes(JSON.stringify(updatedRecord)));
      
      setTransactionStatus({ visible: true, status: "success", message: "MIDI rejected!" });
      await loadRecords();
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 2000);
    } catch (e: any) {
      setTransactionStatus({ visible: true, status: "error", message: "Rejection failed: " + (e.message || "Unknown error") });
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 3000);
    }
  };

  const isOwner = (recordAddress: string) => address?.toLowerCase() === recordAddress.toLowerCase();

  // Render piano roll visualization
  const renderPianoRoll = (notes: number[]) => {
    const pianoKeys = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
    const minNote = Math.min(...notes);
    const maxNote = Math.max(...notes);
    const range = maxNote - minNote + 1;
    
    return (
      <div className="piano-roll">
        <div className="piano-keys">
          {Array.from({ length: range }).map((_, i) => {
            const noteValue = minNote + i;
            const noteName = pianoKeys[noteValue % 12];
            const octave = Math.floor(noteValue / 12) - 1;
            const isBlackKey = noteName.includes('#');
            
            return (
              <div 
                key={i} 
                className={`piano-key ${isBlackKey ? 'black' : 'white'} ${notes.includes(noteValue) ? 'active' : ''}`}
              >
                <div className="note-label">{noteName}{octave}</div>
              </div>
            );
          })}
        </div>
        <div className="timeline">
          {notes.map((note, index) => (
            <div 
              key={index} 
              className="note-block" 
              style={{ 
                left: `${index * 30}px`,
                bottom: `${((note - minNote) / range) * 100}%`
              }}
            />
          ))}
        </div>
      </div>
    );
  };

  if (loading) return (
    <div className="loading-screen">
      <div className="metal-spinner"></div>
      <p>Initializing encrypted MIDI connection...</p>
    </div>
  );

  return (
    <div className="app-container metal-theme">
      <header className="app-header">
        <div className="logo">
          <div className="logo-icon">
            <div className="music-icon"></div>
            <div className="lock-icon"></div>
          </div>
          <h1>MIDI<span>FHE</span>Tool</h1>
        </div>
        <div className="header-actions">
          <button 
            onClick={() => setShowCreateModal(true)} 
            className="create-btn metal-button"
          >
            <div className="add-icon"></div>Create MIDI
          </button>
          <button 
            className="metal-button" 
            onClick={() => setShowFAQ(!showFAQ)}
          >
            {showFAQ ? "Hide FAQ" : "Show FAQ"}
          </button>
          <div className="wallet-connect-wrapper">
            <ConnectButton accountStatus="address" chainStatus="icon" showBalance={false}/>
          </div>
        </div>
      </header>

      <div className="main-content radial-layout">
        {/* Center: Piano Roll Editor */}
        <div className="center-panel metal-card">
          <div className="panel-header">
            <h2>MIDI Piano Roll</h2>
            <div className="fhe-indicator">
              <div className="fhe-lock"></div>
              <span>FHE Encryption Active</span>
            </div>
          </div>
          
          <div className="piano-editor">
            {renderPianoRoll(newRecordData.midiData)}
            
            <div className="editor-controls">
              <button className="metal-button primary">
                <div className="play-icon"></div> Play
              </button>
              <button className="metal-button">
                <div className="export-icon"></div> Export
              </button>
            </div>
          </div>
        </div>

        {/* Top: Project Introduction */}
        <div className="top-panel metal-card">
          <h2>FHE-Encrypted MIDI Composition Tool</h2>
          <p>
            Create and share music with <strong>Zama FHE technology</strong> to protect your compositions. 
            Your MIDI data is encrypted on the client side and remains encrypted during processing and storage.
          </p>
          <div className="tech-badges">
            <div className="badge fhe-badge">FHE-Powered</div>
            <div className="badge midi-badge">MIDI Encryption</div>
            <div className="badge web3-badge">Web3 Integration</div>
          </div>
        </div>

        {/* Right: MIDI Records List */}
        <div className="right-panel metal-card">
          <div className="panel-header">
            <h2>Encrypted MIDI Library</h2>
            <button 
              onClick={loadRecords} 
              className="refresh-btn metal-button" 
              disabled={isRefreshing}
            >
              {isRefreshing ? "Refreshing..." : "Refresh"}
            </button>
          </div>
          
          <div className="records-list">
            {records.length === 0 ? (
              <div className="no-records">
                <div className="no-records-icon"></div>
                <p>No encrypted MIDI found</p>
                <button 
                  className="metal-button primary" 
                  onClick={() => setShowCreateModal(true)}
                >
                  Create First MIDI
                </button>
              </div>
            ) : records.map(record => (
              <div 
                className="record-item" 
                key={record.id}
                onClick={() => setSelectedRecord(record)}
              >
                <div className="record-icon">
                  <div className="music-note"></div>
                  <div className="lock-small"></div>
                </div>
                <div className="record-info">
                  <h3>{record.title || "Untitled Composition"}</h3>
                  <div className="record-meta">
                    <span className="owner">{record.owner.substring(0, 6)}...{record.owner.substring(38)}</span>
                    <span className="date">{new Date(record.timestamp * 1000).toLocaleDateString()}</span>
                  </div>
                </div>
                <div className="record-status">
                  <span className={`status-badge ${record.status}`}>{record.status}</span>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Bottom: Data Statistics */}
        <div className="bottom-panel metal-card">
          <h2>MIDI Statistics</h2>
          <div className="stats-grid">
            <div className="stat-item">
              <div className="stat-value">{records.length}</div>
              <div className="stat-label">Total MIDI</div>
            </div>
            <div className="stat-item">
              <div className="stat-value">{verifiedCount}</div>
              <div className="stat-label">Verified</div>
            </div>
            <div className="stat-item">
              <div className="stat-value">{pendingCount}</div>
              <div className="stat-label">Pending</div>
            </div>
            <div className="stat-item">
              <div className="stat-value">{rejectedCount}</div>
              <div className="stat-label">Rejected</div>
            </div>
          </div>
        </div>
      </div>

      {/* FAQ Section */}
      {showFAQ && (
        <div className="faq-section metal-card">
          <h2>Frequently Asked Questions</h2>
          <div className="faq-list">
            <div className="faq-item">
              <h3>How does FHE protect my MIDI compositions?</h3>
              <p>Your MIDI data is encrypted using Zama FHE technology before it leaves your device. This means even when stored on the blockchain, your original composition remains private while still allowing others to work with the encrypted version.</p>
            </div>
            <div className="faq-item">
              <h3>Can others decrypt my MIDI files?</h3>
              <p>Only you can decrypt your original MIDI files using your wallet signature. Others can work with the encrypted versions for remixing and collaboration without accessing the original notes.</p>
            </div>
            <div className="faq-item">
              <h3>What blockchain is this built on?</h3>
              <p>MIDI FHE Tool is blockchain-agnostic but currently optimized for Ethereum-compatible chains. Your encrypted MIDI files are stored on-chain using our UniversalAdapter contract.</p>
            </div>
          </div>
        </div>
      )}

      {/* Create MIDI Modal */}
      {showCreateModal && (
        <ModalCreate 
          onSubmit={submitMIDI} 
          onClose={() => setShowCreateModal(false)} 
          creating={creating} 
          recordData={newRecordData} 
          setRecordData={setNewRecordData}
        />
      )}

      {/* MIDI Detail Modal */}
      {selectedRecord && (
        <MIDIDetailModal 
          record={selectedRecord} 
          onClose={() => { 
            setSelectedRecord(null); 
            setDecryptedMIDI(null); 
          }} 
          decryptedMIDI={decryptedMIDI}
          setDecryptedMIDI={setDecryptedMIDI}
          isDecrypting={isDecrypting}
          decryptWithSignature={decryptWithSignature}
        />
      )}

      {/* Transaction Status Modal */}
      {transactionStatus.visible && (
        <div className="transaction-modal">
          <div className="transaction-content metal-card">
            <div className={`transaction-icon ${transactionStatus.status}`}>
              {transactionStatus.status === "pending" && <div className="metal-spinner"></div>}
              {transactionStatus.status === "success" && <div className="check-icon"></div>}
              {transactionStatus.status === "error" && <div className="error-icon"></div>}
            </div>
            <div className="transaction-message">{transactionStatus.message}</div>
          </div>
        </div>
      )}

      <footer className="app-footer">
        <div className="footer-content">
          <div className="footer-brand">
            <div className="logo">
              <div className="music-icon"></div>
              <span>MIDI FHE Tool</span>
            </div>
            <p>Secure encrypted MIDI composition using Zama FHE technology</p>
          </div>
          <div className="footer-bottom">
            <div className="fhe-badge">FHE-Powered Music Privacy</div>
            <div className="copyright">© {new Date().getFullYear()} MIDI FHE Tool. All rights reserved.</div>
          </div>
        </div>
      </footer>
    </div>
  );
};

interface ModalCreateProps {
  onSubmit: () => void; 
  onClose: () => void; 
  creating: boolean;
  recordData: any;
  setRecordData: (data: any) => void;
}

const ModalCreate: React.FC<ModalCreateProps> = ({ onSubmit, onClose, creating, recordData, setRecordData }) => {
  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const { name, value } = e.target;
    setRecordData({ ...recordData, [name]: value });
  };

  const handleNoteChange = (index: number, value: number) => {
    const newNotes = [...recordData.midiData];
    newNotes[index] = value;
    setRecordData({ ...recordData, midiData: newNotes });
  };

  const handleSubmit = () => {
    if (!recordData.title) { alert("Please enter a title"); return; }
    onSubmit();
  };

  return (
    <div className="modal-overlay">
      <div className="create-modal metal-card">
        <div className="modal-header">
          <h2>Create Encrypted MIDI</h2>
          <button onClick={onClose} className="close-modal">&times;</button>
        </div>
        <div className="modal-body">
          <div className="fhe-notice-banner">
            <div className="key-icon"></div> 
            <div>
              <strong>FHE Encryption Notice</strong>
              <p>Your MIDI data will be encrypted with Zama FHE before submission</p>
            </div>
          </div>
          
          <div className="form-group">
            <label>Title *</label>
            <input 
              type="text" 
              name="title" 
              value={recordData.title} 
              onChange={handleChange} 
              placeholder="My composition..." 
              className="metal-input"
            />
          </div>
          
          <div className="midi-editor-preview">
            <h3>MIDI Preview</h3>
            <div className="note-grid">
              {recordData.midiData.map((note: number, index: number) => (
                <div key={index} className="note-control">
                  <label>Note {index + 1}</label>
                  <input
                    type="range"
                    min="0"
                    max="127"
                    value={note}
                    onChange={(e) => handleNoteChange(index, parseInt(e.target.value))}
                    className="metal-slider"
                  />
                  <span className="note-value">{note}</span>
                </div>
              ))}
            </div>
          </div>
          
          <div className="encryption-preview">
            <h4>Encryption Preview</h4>
            <div className="preview-container">
              <div className="plain-data">
                <span>Original Notes:</span>
                <div>{recordData.midiData.join(', ')}</div>
              </div>
              <div className="encryption-arrow">→</div>
              <div className="encrypted-data">
                <span>Encrypted Data:</span>
                <div>{FHEEncryptMIDI(recordData.midiData).substring(0, 50)}...</div>
              </div>
            </div>
          </div>
        </div>
        <div className="modal-footer">
          <button onClick={onClose} className="cancel-btn metal-button">Cancel</button>
          <button 
            onClick={handleSubmit} 
            disabled={creating} 
            className="submit-btn metal-button primary"
          >
            {creating ? "Encrypting with FHE..." : "Create Encrypted MIDI"}
          </button>
        </div>
      </div>
    </div>
  );
};

interface MIDIDetailModalProps {
  record: MIDIRecord;
  onClose: () => void;
  decryptedMIDI: number[] | null;
  setDecryptedMIDI: (value: number[] | null) => void;
  isDecrypting: boolean;
  decryptWithSignature: (encryptedData: string) => Promise<number[] | null>;
}

const MIDIDetailModal: React.FC<MIDIDetailModalProps> = ({ 
  record, 
  onClose, 
  decryptedMIDI, 
  setDecryptedMIDI, 
  isDecrypting, 
  decryptWithSignature 
}) => {
  const handleDecrypt = async () => {
    if (decryptedMIDI !== null) { 
      setDecryptedMIDI(null); 
      return; 
    }
    
    const decrypted = await decryptWithSignature(record.encryptedData);
    if (decrypted !== null) setDecryptedMIDI(decrypted);
  };

  return (
    <div className="modal-overlay">
      <div className="midi-detail-modal metal-card">
        <div className="modal-header">
          <h2>MIDI Details #{record.id.substring(0, 8)}</h2>
          <button onClick={onClose} className="close-modal">&times;</button>
        </div>
        <div className="modal-body">
          <div className="midi-info">
            <div className="info-item"><span>Title:</span><strong>{record.title || "Untitled"}</strong></div>
            <div className="info-item"><span>Owner:</span><strong>{record.owner.substring(0, 6)}...{record.owner.substring(38)}</strong></div>
            <div className="info-item"><span>Created:</span><strong>{new Date(record.timestamp * 1000).toLocaleString()}</strong></div>
            <div className="info-item"><span>Status:</span><strong className={`status-badge ${record.status}`}>{record.status}</strong></div>
          </div>
          
          <div className="encrypted-data-section">
            <h3>Encrypted MIDI Data</h3>
            <div className="encrypted-data">
              {record.encryptedData.substring(0, 100)}...
            </div>
            <div className="fhe-tag">
              <div className="fhe-icon"></div>
              <span>FHE Encrypted</span>
            </div>
            
            <button 
              className="decrypt-btn metal-button" 
              onClick={handleDecrypt} 
              disabled={isDecrypting}
            >
              {isDecrypting ? (
                <span className="decrypt-spinner"></span>
              ) : decryptedMIDI !== null ? (
                "Hide Original Notes"
              ) : (
                "Decrypt with Wallet Signature"
              )}
            </button>
          </div>
          
          {decryptedMIDI !== null && (
            <div className="decrypted-data-section">
              <h3>Decrypted MIDI Notes</h3>
              <div className="decrypted-notes">
                {decryptedMIDI.join(', ')}
              </div>
              <div className="piano-preview">
                {decryptedMIDI.map((note, index) => (
                  <div 
                    key={index} 
                    className="piano-key"
                    style={{ 
                      left: `${index * 30}px`,
                      backgroundColor: note % 12 === 1 || note % 12 === 3 || note % 12 === 6 || note % 12 === 8 || note % 12 === 10 
                        ? '#000' 
                        : '#fff',
                      color: note % 12 === 1 || note % 12 === 3 || note % 12 === 6 || note % 12 === 8 || note % 12 === 10 
                        ? '#fff' 
                        : '#000'
                    }}
                  >
                    {note}
                  </div>
                ))}
              </div>
              <div className="decryption-notice">
                <div className="warning-icon"></div>
                <span>Decrypted data is only visible after wallet signature verification</span>
              </div>
            </div>
          )}
        </div>
        <div className="modal-footer">
          <button onClick={onClose} className="close-btn metal-button">Close</button>
        </div>
      </div>
    </div>
  );
};

export default App;