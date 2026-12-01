# Mobile coding guidelines

Conventions for `mobile/`, in priority order: correctness, readability, simplicity, separation of responsibilities,
maintainability, testability, performance. Prefer a straightforward implementation over a clever or abstract one. Do not add
a layer unless it has a real job.

These are engineering conventions for writing and reviewing code. Only the formatting and lint rules in
[Tooling](#tooling-eslint-and-prettier) are enforced by tools. How the app behaves at runtime, including its guarantees and
their limits, is described in [docs/ARCHITECTURE.md](../docs/ARCHITECTURE.md#mobile-app).

## Structure

```
app/                      Expo Router routes: screen composition and rendering only
src/components/           UI primitives and theme shared by every feature
src/hooks/                Shared hooks (for example useNow)
src/utils/                Pure helpers: formatting, ids, ordering guard
src/transport/            External communication
  ChargingTransport.ts      the interface, ApiError / NetworkError, HTTP outcome rules
  cloud/                    REST + application WebSocket
  ble/                      BLE: permissions, discovery, GATT channel, framing and validation, state mapping, lifecycle
src/features/charging/    Charging rules, state, orchestration, screen hooks, feature components
src/features/diagnostics/ Diagnostics logic and components
test/                     Unit tests (node:test); no native modules
```

Create a module only when it has a meaningful responsibility. No empty folders, barrel files, base classes, dependency-injection
containers, repository layers or generic transport frameworks.

## Layers and who may depend on whom

The intended dependency directions. Nothing enforces them automatically; keep new code within them.

| Layer                  | Files                                                                                                                  | May import                               | Must not import                                            |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- | ---------------------------------------------------------- |
| Business rules         | `features/charging/rules.ts`, `pollPolicy.ts`, `diagnostics/classifyTransaction.ts`, `transport/ble/sessionMapping.ts` | types, other pure modules                | React, React Native, Zustand, `react-native-ble-plx`, Expo |
| State                  | `features/charging/store.ts`                                                                                           | types, rules types                       | transports, orchestration                                  |
| Orchestration          | `commands.ts`, `cloudSync.ts`, `bleLink.ts`, `reconciliation.ts`, `lifecycle.ts`                                       | store, rules, transports                 | React components                                           |
| External communication | `transport/**`                                                                                                         | types, pure helpers                      | store, features                                            |
| Presentation           | `app/**`, `**/components/**`, `hooks.ts`                                                                               | everything above through hooks and props | transports directly                                        |

Screens call a screen hook (`useChargerScreen`, `useSessionScreen`, `useDiagnosticsScreen`) and pass understandable data and
callbacks to components. Ordinary presentation logic (labels, simple conditions, layout) stays in the component.

## Correctness rules that must not regress

- **One set of rules at both boundaries.** The buttons and `runCommand` call the same `checkStartEligibility` / `checkStopEligibility`.
  A disabled button is never the only protection. Register the in-flight operation synchronously, before any `await`.
- **State comes from the charger, not from the command.** A successful start or stop response is never shown as charging or completed.
- **Uncertain commands are never resent blindly and never dismissed.** Only a fresh observation received after the command was
  sent settles one. Retry is allowed only where the receiver de-duplicates by request id, which is the cloud backend (in
  memory, 10 minutes) and not the BLE gateway. Only a definitely failed command may be dismissed. The outcome flow is in
  [ARCHITECTURE.md](../docs/ARCHITECTURE.md#command-outcomes).
- **The logical request id is preserved end to end** (Idempotency-Key for cloud, command id for BLE).
- **Fresh data after any (re)connect.** The BLE observation is cleared when the link drops; the state stays unknown until a new status arrives.
  The last known state may be displayed but must not drive decisions.
- **Keep link freshness and telemetry freshness separate** (a silent link versus live link carrying old EVerest data).
- **Overlapping reads must not reorder:** use `createLatestWinsGuard` for any request that can overlap another read of the same data.
- **Serialize GATT writes**; never interleave the chunks of two messages. Fail everything in flight when the link closes.
- **Validate external payloads at runtime** before trusting them: REST responses and BLE payloads. A WebSocket frame is only a
  change signal and is not schema-validated. Treat ambiguous HTTP errors on a command as uncertain.
- **Timeouts cover the whole HTTP exchange**, including reading the body.
- Never show an unknown identifier as a real one (for example an unknown OCPP transaction id).

## Tooling: ESLint and Prettier

Prettier owns formatting (`mobile/.prettierrc.json`: single quotes, 120 columns, trailing commas). ESLint 9 (flat config in
`eslint.config.js`, based on `eslint-config-expo`) owns correctness; `eslint-config-prettier` turns off every rule that would fight Prettier.
Besides the Expo and React Hooks rules it enforces `eqeqeq`, `no-nested-ternary`, `curly` (multi-line), no `any`, inline `type` imports and
no unused variables. Run these from `mobile/` (the same scripts exist in `server/`):

```bash
npm run check         # typecheck + lint + format check + tests (run before finishing)
npm run lint:fix      # apply ESLint fixes
npm run format        # apply Prettier
```

Do not disable a rule to make a warning go away: fix the code, or explain the exception in a comment next to a narrowly scoped disable.

## Code style

- Meaningful names. Prefer early returns. No nested ternaries and no long boolean expressions: give a condition a name
  (`const hasSettled = ...`).
- Explicit types where they aid understanding; avoid type assertions (`as`), and do not use `any`.
- A function does one thing. Comments explain reasoning, constraints and non-obvious decisions, not what the next line does. No history comments, no unused imports (`tsc --noUnusedLocals --noUnusedParameters` must be clean).
- Consistent naming: `checkX` for eligibility, `resolveX` for reconciliation, `selectX` for store selectors, `useXScreen` for screen hooks.

## State, performance and cleanup

- Use granular Zustand selectors; group several with `useShallow`. Do not subscribe to the whole store in a screen.
- Do not add `useMemo`, `useCallback` or `React.memo` without a measured or clearly reasoned need.
- Every timer, subscription and socket is cleaned up. Pause cloud polling in the background, back off after failures, and poll slowly
  while Bluetooth is the selected transport.

## Testing

Business rules, mapping, framing and orchestration helpers are tested as pure unit tests with `node:test` (`npm test`).
Native modules are replaced by structural ports (`GattWritePort`, `ScanSource`) so tests need no device. Every reliability fix needs a regression test.
Behaviour that depends on a real phone (BLE radio, permissions, backgrounding) is verified on the device and reported as such.

## Expo

Routes live in `app/`. Use `npx expo install` to add packages; native changes need a development build (see
[docs/SETUP.md](../docs/SETUP.md#android-development-build-path-b2)).
