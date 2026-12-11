import React from 'react';
import { FIREBASE_CONSOLE_LINKS } from '../services/firebase';

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
  isQuota: boolean;
}

class ErrorBoundary extends React.Component<{ children: React.ReactNode }, ErrorBoundaryState> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = {
      hasError: false,
      errorMessage: '',
      isQuota: false
    };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    const msg = error?.message || 'Unexpected application error';
    const isQuota = /quota exceeded/i.test(msg) || /resource-exhausted/i.test(msg);
    return {
      hasError: true,
      errorMessage: msg,
      isQuota
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('App ErrorBoundary caught:', error, info);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6 font-sans">
          <div className="bg-white border border-slate-200 rounded-2xl max-w-lg w-full p-8 space-y-5 shadow-sm">
            <h2 className="text-xl font-black text-slate-900">
              {this.state.isQuota ? 'Firestore Daily Free Quota Reached' : 'Workspace Sync Interrupted'}
            </h2>
            <p className="text-sm text-slate-600 leading-relaxed">
              {this.state.isQuota
                ? 'Your Spark free-tier daily Firestore limit was reached. Quotas reset automatically at midnight Pacific time.'
                : 'An unexpected data synchronization error occurred. Your local cached workspace remains safe.'}
            </p>
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 text-xs font-mono text-slate-600 break-words max-h-32 overflow-y-auto">
              {this.state.errorMessage}
            </div>
            <div className="flex flex-wrap gap-3 pt-2">
              <button
                type="button"
                onClick={() => this.setState({ hasError: false, errorMessage: '', isQuota: false })}
                className="px-4 py-2.5 bg-blue-600 text-white text-xs font-bold rounded-xl hover:bg-blue-700"
              >
                Reload Workspace
              </button>
              {this.state.isQuota && (
                <a
                  href={FIREBASE_CONSOLE_LINKS.upgradeDialog}
                  target="_blank"
                  rel="noreferrer"
                  className="px-4 py-2.5 bg-slate-900 text-white text-xs font-bold rounded-xl hover:bg-slate-800"
                >
                  Open Firebase Quota Console
                </a>
              )}
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

export default ErrorBoundary;
