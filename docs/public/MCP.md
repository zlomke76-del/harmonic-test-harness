# Harmonic public test harness MCP pilot v0.1.0

A local stdio server implementing a limited MCP 2025-11-25 handshake, tools and resources subset. Node.js 22.13+; no npm install or credentials required for this pilot. The package remains npm-private.

Configure a compatible local client (use your actual absolute path):

```json
{"mcpServers":{"harmonic-test-harness":{"command":"node","args":["/absolute/path/to/harmonic-test-harness/mcp/server.mjs"]}}}
```

Run `npm run test:mcp` to test the server. `npm run mcp` starts it; stdout carries only JSON-RPC messages from the Node process (npm itself may emit a startup banner, so use direct Node invocation for client configuration).

Tools: `describe_harness`, `list_examinations`, `get_claim_boundaries`, `get_falsification_guide`, `run_synthetic_refund`. All accept no arguments. Four fixed documentation resources expose claim boundaries, validation, falsification and integration. The synthetic tool runs the existing fixed interruption-continuity-resumption script, returns its actual parsed journal and ledger, and supplies hashes of the local runner, receiver and raw output. The output digest is over the original stdout bytes, not a reserialization of the parsed object. Digests do not authenticate the source. A failed local execution returns a tool error rather than a favorable result. The child receives no inherited environment variables and has a fixed timeout/output limit. No arbitrary command, path, live replay, provider key, production action or permit tool is exposed. This is not an OS sandbox: use a trusted checkout and review source before running local code.

The existing synthetic reference receiver is single-process. A pass does not demonstrate live Harmonic behavior, independent reproduction, or production non-bypassability. Other existing tests and the live API example remain manual only. Existing receiver and frozen fixtures are unchanged. The local server does not modify the existing hosted HTTP routes. Remote MCP, current 2026 protocol support, full conformance and third-party client testing are not included.
