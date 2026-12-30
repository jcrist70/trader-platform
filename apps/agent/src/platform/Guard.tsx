/**
 * When a part of the page fails to draw itself (0.36.1), that part says so in its place and the rest stays: it used to
 * take the whole page with it. What happened can be downloaded for the developer. No keys are on this page.
 */
import { Component, type ReactNode } from "react";

interface Props {
  /** What it is, in words: "The drawing". */
  what: string;
  children: ReactNode;
  /** What was being worked on, for the report. */
  about?: () => string;
  /** Another value draws it afresh: what failed has changed. */
  again?: unknown;
  /** Before it is tried again. */
  onAgain?: () => void;
  /** Ways on from here, beside trying again. */
  ways?: { label: string; go: () => void }[];
}
export class Guard extends Component<Props, { error: Error | null; where: string }> {
  override state = { error: null as Error | null, where: "" };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  override componentDidCatch(error: Error, info: { componentStack?: string | null }) {
    this.setState({ where: info.componentStack ?? "" });
    console.error(this.props.what, error);
  }
  override componentDidUpdate(was: Props) {
    if (this.state.error && was.again !== this.props.again) this.setState({ error: null, where: "" });
  }
  private download = () => {
    const { error, where } = this.state;
    let about = "";
    try {
      about = this.props.about?.() ?? "";
    } catch (e) {
      about = `(could not be read: ${(e as Error).message})`;
    }
    const text = [`# ${this.props.what} failed to draw itself`, `${new Date().toISOString()} · ${location.pathname} · ${navigator.userAgent} · window ${innerWidth}×${innerHeight}`, `## The error\n${error?.stack ?? error?.message ?? "unknown"}`, `## Where\n${where.trim()}`, about ? `## What was being worked on\n${about}` : ""].filter(Boolean).join("\n\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type: "text/markdown" }));
    a.download = `page-failure-${new Date().toISOString().slice(0, 16).replace(/[T:]/g, "-")}.md`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  };
  override render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div role="alert" className="guard" style={{ margin: 12, padding: 14, border: "1px solid #b98a2f", borderRadius: 8, background: "#121a22", color: "#e5edf7", fontSize: 13.5 }}>
        <p style={{ margin: "0 0 4px" }}>
          <b>{this.props.what} could not be shown.</b> The rest of the page is as it was.
        </p>
        <p style={{ margin: "0 0 10px", color: "#9fb0c2" }}>{error.message}</p>
        <span style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {this.props.ways?.map((w) => (
            <button
              key={w.label}
              type="button"
              className="btn"
              onClick={() => {
                w.go();
                this.setState({ error: null, where: "" });
              }}
            >
              {w.label}
            </button>
          ))}
          <button type="button" className="btn" onClick={() => (this.props.onAgain?.(), this.setState({ error: null, where: "" }))}>
            Try again
          </button>
          <button type="button" className="btn" onClick={this.download}>
            Download a report for the developer
          </button>
        </span>
      </div>
    );
  }
}
