import { Component } from 'react';
import { Link } from 'react-router-dom';

export default class PageErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch(error, info) {
    console.error('[AMS] A route section failed while rendering:', error, info);
  }

  render() {
    if (!this.state.hasError) return this.props.children;

    return (
      <section role="alert" className="mx-auto my-8 max-w-2xl rounded-2xl border border-rose-200 bg-white p-6 shadow-sm sm:p-8">
        <div className="mx-auto mb-4 grid h-11 w-11 place-items-center rounded-full bg-rose-50 text-xl font-bold text-rose-700">!</div>
        <h2 className="text-center text-lg font-bold text-slate-900">This section could not be displayed</h2>
        <p className="mx-auto mt-2 max-w-lg text-center text-sm leading-6 text-slate-600">
          The section encountered a display error. Your saved attendance records are not changed by this rendering failure. You can open another section or reload this one.
        </p>
        <div className="mt-5 flex flex-wrap justify-center gap-2">
          <Link to="/" className="rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-700">Open dashboard</Link>
          <button type="button" onClick={() => window.location.reload()} className="rounded-lg border border-slate-200 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50">Reload application</button>
        </div>
      </section>
    );
  }
}
