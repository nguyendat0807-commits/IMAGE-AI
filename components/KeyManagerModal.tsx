import React, { useState, useEffect } from 'react';
import { Icon } from './icons';
import {
    getApiKeys,
    addApiKey,
    removeApiKey,
    getActiveKeyIndex,
    setActiveKeyIndex,
    maskKey,
    type ApiKeyInfo
} from '../services/keyManager';

interface KeyManagerModalProps {
    isOpen: boolean;
    onClose: () => void;
    lang: 'vi' | 'en';
}

export const KeyManagerModal: React.FC<KeyManagerModalProps> = ({ isOpen, onClose, lang }) => {
    const [keys, setKeys] = useState<ApiKeyInfo[]>([]);
    const [activeIndex, setActiveIndex] = useState<number>(0);
    const [newKey, setNewKey] = useState('');
    const [error, setError] = useState('');
    const [success, setSuccess] = useState('');

    // Load keys when modal opens
    useEffect(() => {
        if (isOpen) {
            loadKeys();
        }
    }, [isOpen]);

    const loadKeys = () => {
        const storedKeys = getApiKeys();
        setKeys(storedKeys);
        setActiveIndex(getActiveKeyIndex());
        setError('');
        setSuccess('');
    };

    const handleAddKey = () => {
        setError('');
        setSuccess('');

        if (!newKey.trim()) {
            setError(lang === 'vi' ? 'Vui lòng nhập API key' : 'Please enter an API key');
            return;
        }

        // Basic validation: Gemini API keys typically start with "AIza"
        if (!newKey.trim().startsWith('AIza')) {
            setError(lang === 'vi' ? 'API key không hợp lệ (phải bắt đầu bằng "AIza")' : 'Invalid API key (must start with "AIza")');
            return;
        }

        const added = addApiKey(newKey);
        if (added) {
            setSuccess(lang === 'vi' ? 'Đã thêm API key thành công!' : 'API key added successfully!');
            setNewKey('');
            loadKeys();

            // Clear success message after 2 seconds
            setTimeout(() => setSuccess(''), 2000);
        } else {
            setError(lang === 'vi' ? 'Không thể thêm key (có thể đã tồn tại)' : 'Could not add key (may already exist)');
        }
    };

    const handleRemoveKey = (index: number) => {
        const removed = removeApiKey(index);
        if (removed) {
            setSuccess(lang === 'vi' ? 'Đã xóa API key' : 'API key removed');
            loadKeys();
            setTimeout(() => setSuccess(''), 2000);
        }
    };

    const handleSetActive = (index: number) => {
        const success = setActiveKeyIndex(index);
        if (success) {
            setActiveIndex(index);
            setSuccess(lang === 'vi' ? 'Đã đổi key hoạt động' : 'Active key changed');
            setTimeout(() => setSuccess(''), 2000);
        }
    };

    const handleKeyPress = (e: React.KeyboardEvent) => {
        if (e.key === 'Enter') {
            handleAddKey();
        }
    };

    if (!isOpen) return null;

    const text = {
        title: lang === 'vi' ? 'Quản Lý Gemini API Keys' : 'Manage Gemini API Keys',
        inputPlaceholder: lang === 'vi' ? 'Nhập Gemini API Key (AIza...)' : 'Enter Gemini API Key (AIza...)',
        addButton: lang === 'vi' ? 'Thêm' : 'Add',
        noKeys: lang === 'vi' ? 'Chưa có API key nào. Thêm key để bắt đầu.' : 'No API keys yet. Add a key to get started.',
        active: lang === 'vi' ? 'Đang dùng' : 'Active',
        setActive: lang === 'vi' ? 'Chọn' : 'Set',
        deleteButton: lang === 'vi' ? 'Xóa' : 'Delete',
        closeButton: lang === 'vi' ? 'Đóng' : 'Close',
        infoText: lang === 'vi'
            ? '💡 API keys được lưu trong trình duyệt của bạn và không được gửi đến server.'
            : '💡 API keys are stored in your browser and are never sent to the server.',
        howToGet: lang === 'vi'
            ? 'Lấy API key miễn phí tại: '
            : 'Get a free API key at: '
    };

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm animate-fade-in">
            <div className="bg-[var(--bg-surface-1)] border border-[var(--border-1)] rounded-2xl shadow-2xl w-full max-w-2xl max-h-[90vh] overflow-hidden flex flex-col m-4">
                {/* Header */}
                <div className="flex justify-between items-center p-6 border-b border-[var(--border-1)]">
                    <h2 className="text-2xl font-bold text-[var(--text-primary)] flex items-center gap-2">
                        <Icon name="key" className="w-6 h-6" />
                        {text.title}
                    </h2>
                    <button
                        onClick={onClose}
                        className="p-2 hover:bg-[var(--bg-surface-3)] rounded-full transition-colors"
                        aria-label="Close"
                    >
                        <Icon name="x-mark" className="w-6 h-6 text-[var(--text-secondary)]" />
                    </button>
                </div>

                {/* Content */}
                <div className="flex-1 overflow-y-auto p-6 space-y-6">
                    {/* Add New Key Section */}
                    <div className="space-y-3">
                        <label className="block text-sm font-semibold text-[var(--text-primary)]">
                            {lang === 'vi' ? 'Thêm API Key Mới' : 'Add New API Key'}
                        </label>
                        <div className="flex gap-2">
                            <input
                                type="text"
                                value={newKey}
                                onChange={(e) => setNewKey(e.target.value)}
                                onKeyPress={handleKeyPress}
                                placeholder={text.inputPlaceholder}
                                className="flex-1 px-4 py-2.5 bg-[var(--bg-surface-2)] border border-[var(--border-2)] rounded-lg text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:outline-none focus:border-[var(--border-interactive)] transition-colors"
                            />
                            <button
                                onClick={handleAddKey}
                                className="px-6 py-2.5 bg-[var(--bg-interactive)] hover:bg-[var(--bg-interactive-hover)] text-white font-semibold rounded-lg transition-colors flex items-center gap-2"
                            >
                                <Icon name="plus-circle" className="w-5 h-5" />
                                {text.addButton}
                            </button>
                        </div>

                        {/* Error/Success Messages */}
                        {error && (
                            <div className="flex items-center gap-2 p-3 bg-red-500/10 border border-red-500/30 rounded-lg text-red-500 text-sm">
                                <Icon name="exclamation-triangle" className="w-5 h-5 flex-shrink-0" />
                                <span>{error}</span>
                            </div>
                        )}
                        {success && (
                            <div className="flex items-center gap-2 p-3 bg-green-500/10 border border-green-500/30 rounded-lg text-green-500 text-sm">
                                <Icon name="check-circle" className="w-5 h-5 flex-shrink-0" />
                                <span>{success}</span>
                            </div>
                        )}
                    </div>

                    {/* API Keys List */}
                    <div className="space-y-3">
                        <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                            {lang === 'vi' ? 'API Keys Đã Lưu' : 'Saved API Keys'} ({keys.length})
                        </h3>

                        {keys.length === 0 ? (
                            <div className="p-8 text-center border-2 border-dashed border-[var(--border-2)] rounded-lg">
                                <Icon name="key" className="w-12 h-12 mx-auto mb-3 text-[var(--text-tertiary)] opacity-50" />
                                <p className="text-[var(--text-tertiary)] text-sm">{text.noKeys}</p>
                            </div>
                        ) : (
                            <div className="space-y-2">
                                {keys.map((keyInfo, index) => (
                                    <div
                                        key={index}
                                        className={`flex items-center justify-between p-4 rounded-lg border transition-all ${index === activeIndex
                                                ? 'bg-[var(--bg-interactive)]/10 border-[var(--border-interactive)]'
                                                : 'bg-[var(--bg-surface-2)] border-[var(--border-2)] hover:border-[var(--border-1)]'
                                            }`}
                                    >
                                        <div className="flex items-center gap-3 flex-1 min-w-0">
                                            <div className={`w-2 h-2 rounded-full ${index === activeIndex ? 'bg-green-500' : 'bg-gray-400'}`} />
                                            <code className="text-sm font-mono text-[var(--text-primary)] truncate">
                                                {maskKey(keyInfo.key)}
                                            </code>
                                            {index === activeIndex && (
                                                <span className="px-2 py-0.5 bg-green-500/20 text-green-600 text-xs font-bold rounded">
                                                    {text.active}
                                                </span>
                                            )}
                                        </div>

                                        <div className="flex items-center gap-2">
                                            {index !== activeIndex && (
                                                <button
                                                    onClick={() => handleSetActive(index)}
                                                    className="px-3 py-1.5 text-xs font-semibold bg-[var(--bg-surface-3)] hover:bg-[var(--bg-interactive)] hover:text-white text-[var(--text-primary)] rounded-md transition-colors"
                                                >
                                                    {text.setActive}
                                                </button>
                                            )}
                                            <button
                                                onClick={() => handleRemoveKey(index)}
                                                className="p-2 hover:bg-red-500/10 text-red-500 rounded-md transition-colors"
                                                title={text.deleteButton}
                                            >
                                                <Icon name="trash" className="w-4 h-4" />
                                            </button>
                                        </div>
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>

                    {/* Info Section */}
                    <div className="p-4 bg-[var(--bg-surface-2)] border border-[var(--border-2)] rounded-lg space-y-2">
                        <p className="text-xs text-[var(--text-secondary)]">
                            {text.infoText}
                        </p>
                        <p className="text-xs text-[var(--text-secondary)]">
                            {text.howToGet}
                            <a
                                href="https://aistudio.google.com/app/apikey"
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-[var(--text-accent)] hover:underline font-semibold"
                            >
                                aistudio.google.com/app/apikey
                            </a>
                        </p>
                    </div>
                </div>

                {/* Footer */}
                <div className="p-6 border-t border-[var(--border-1)] flex justify-end">
                    <button
                        onClick={onClose}
                        className="px-6 py-2.5 bg-[var(--bg-surface-3)] hover:bg-[var(--bg-surface-2)] text-[var(--text-primary)] font-semibold rounded-lg transition-colors"
                    >
                        {text.closeButton}
                    </button>
                </div>
            </div>
        </div>
    );
};
