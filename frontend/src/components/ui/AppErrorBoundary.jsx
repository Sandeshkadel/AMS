import { Component } from 'react';

export default class AppErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch(error, info) {
    // Keep the diagnostic in the browser console without exposing internals
    // or user/session data in the public fallback UI.
    console.error('[AMS] A page crashed while rendering:', error, info);
  }

  render() {
    if (!this.state.hasError) return this.props.children;

    return (
      <main
        role="alert"
        style={{
          minHeight: '100dvh',
          display: 'grid',
          placeItems: 'center',
          padding: '24px',
          background: '#f8fafc',
          color: '#0f172a',
          fontFamily: 'Inter, ui-sans-serif, system-ui, sans-serif',
        }}
      >
        <section
          style={{
            width: 'min(100%, 480px)',
            padding: '32px',
            border: '1px solid #e2e8f0',
            borderRadius: '20px',
            background: '#fff',
            boxShadow: '0 16px 48px rgba(15, 23, 42, 0.08)',
            textAlign: 'center',
          }}
        >
          <div
            aria-hidden="true"
            style={{
              width: '48px',
              height: '48px',
              margin: '0 auto 16px',
              display: 'grid',
              placeItems: 'center',
              borderRadius: '50%',
              background: '#fee2e2',
              color: '#b91c1c',
              fontSize: '24px',
              fontWeight: 700,
            }}
          >
            !
          </div>
          <h1 style={{ margin: 0, fontSize: '20px', fontWeight: 700 }}>
            This page could not be displayed
          </h1>
          <p style={{ margin: '12px 0 24px', color: '#64748b', lineHeight: 1.6 }}>
            The application encountered an unexpected page error. Your saved
            attendance data has not been changed. Reload the app to try again.
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            style={{
              border: 0,
              borderRadius: '10px',
              padding: '12px 18px',
              background: '#1d4ed8',
              color: '#fff',
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            Reload application
          </button>
        </section>
      </main>
    );
  }
}
