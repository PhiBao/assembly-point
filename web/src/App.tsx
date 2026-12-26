export function App() {
  return (
    <main
      style={{
        minHeight: "100vh",
        background: "var(--paper)",
        color: "var(--ink)",
        fontFamily: "var(--font-ui)",
        padding: "var(--space-7) var(--gutter-mobile)",
      }}
    >
      <div style={{ maxWidth: "var(--page-max)", margin: "0 auto" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "var(--space-3)" }}>
          <img src="/favicon.svg" alt="" width={40} height={40} />
          <span
            style={{
              fontFamily: "var(--font-display)",
              fontSize: "var(--text-h2)",
              fontWeight: 600,
              letterSpacing: "var(--tracking-wordmark)",
            }}
          >
            Assembly Point
          </span>
        </div>
        <h1
          style={{
            fontFamily: "var(--font-display)",
            fontSize: "var(--text-display-xl)",
            lineHeight: "var(--leading-display-xl)",
            letterSpacing: "var(--tracking-display-xl)",
            margin: "var(--space-6) 0 var(--space-4)",
            maxWidth: "16ch",
          }}
        >
          The fire drill your family never runs.
        </h1>
        <p style={{ fontSize: "var(--text-body)", lineHeight: "var(--leading-body)", maxWidth: "62ch", color: "var(--ink-soft)" }}>
          Assembly Point runs fire drills for your family's worst days — the hospital week, the power cut, the
          sitter locked out — and fixes what would fail before it happens.
        </p>
        <p
          style={{
            fontFamily: "var(--font-mono)",
            fontSize: "var(--text-mono)",
            lineHeight: "var(--leading-mono)",
            marginTop: "var(--space-7)",
            color: "var(--ink-soft)",
          }}
        >
          Foundation build · live demo and evidence land as the wiring goes in.
        </p>
      </div>
    </main>
  );
}
