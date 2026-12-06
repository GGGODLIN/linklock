# LinkLock — Native Android `solana:` Payment Link Interceptor & Offline Signed Rate-Lock

Built from scratch during the **CoinGecko × Superteam Long Tail Hackathon — Seeker Mobile Apps** track (Dec 2026) using the official `npx solana-mobile@latest create --template expo-kit-wallet` scaffold (`Expo 58`, `React Native 0.88`, `@solana/kit`, `@wallet-ui/react-native-kit`, `@solana-mobile/skr-domain`, `@solana-mobile/skr-genesis-token`, `react-native-mmkv`, `react-native-quick-crypto`, `heroui-native`, `uniwind`).

- **Installable Signed Release APK (universal `arm64-v8a` + `x86_64`)**: [Download `linklock-v1.0.0-universal-release.apk` (GitHub Release v1.0.0)](https://github.com/GGGODLIN/linklock/releases/tag/v1.0.0)
- **Demo Video (1:21, Android Pixel 9 Emulator + Fake Wallet + Airplane Mode)**: [Watch on YouTube](https://youtu.be/5YJyVQcCwr0)
- **Live Zero-PII CoinGecko Serverless Proxy**: [https://linklock-proxy.vercel.app/api/v1/health](https://linklock-proxy.vercel.app/api/v1/health)

---

## Why LinkLock Only Makes Sense on a Phone

Desktop browser tabs cannot intercept Android system payment links or perform face-to-face Airplane-Mode Ed25519 rate verification:

1. **OS-Level `solana:` Payment Link Guard (`Guard` Tab)**:
   - Registers native Android `ACTION_VIEW` for `solana:` Solana Pay URIs in `AndroidManifest.xml` (`singleTask` + Expo Router `+native-intent`).
   - Intercepts payment links _before_ wallet signing to verify:
     - **3-State Canonical Mint Authenticity**: `Verified Canonical` vs. `SPOOF ALERT` (catches fake lookalike `"USDC"` / `"JUP"` mints immediately) vs. neutral `Unverified Long-Tail SPL Mint`.
     - **Real-Time Multi-Fiat Value & Optional Budget Drift**: Exact scaled `BigInt` math in USD, TWD, EUR, JPY, or SGD with basis-point drift against what you agreed to pay.
     - **Top Solana DEX Pool Depth**: Live reserve TVL & payment-to-pool impact `%` via CoinGecko/GeckoTerminal `include=top_pools`.
     - **Opt-In `.skr` Domain Resolution**: Resolves recipient `.skr` identity via Solana Mainnet RPC only when the user explicitly taps **Resolve .skr** (2s timeout, with explicit retry on RPC error).
   - Seals a tamper-evident **Pre-Sign Verification Receipt** via Mobile Wallet Adapter (`signMessages`) with `paymentStatus: "UNVERIFIED_PRE_SIGN_ONLY"` hard-encoded in the signed bytes so it can never be mistaken for payment proof.

2. **Offline-Verifiable Fiat ↔ Solana Rate-Lock Quotes (`RateLock` & `Verify` Tabs)**:
   - Fetches live CoinGecko pricing via our zero-PII proxy, computes exact `BigInt` ceiling token amounts, locks expiry (`5m` / `15m` / `30m`) and refund rule (`Fiat Equivalent` vs. `Fixed Token`), and signs a versioned canonical `linklock:v1` payload via Mobile Wallet Adapter.
   - Immediately self-verifies the returned MWA `message || 64-byte signature` locally via `OKP/Ed25519` JWK before rendering a pure-SVG QR code + compact `linklock://v1/...` URI.
   - Any counterparty verifies Ed25519 cryptographic integrity, expiry, demo flag, and 1-digit tamper resistance **100% offline in Airplane Mode** with **zero wallet connection** and **zero network requests**.

---

## Screenshots (Real Signed Release APK on Android Pixel 9 Emulator + Fake Wallet)

| 1. Android `ACTION_VIEW` Spoof Mint Catch       | 2. Live CoinGecko Fiat Drift (+23.83%)        | 3. MWA Signed Rate-Lock SVG QR                  | 4. Airplane Mode Offline Ed25519 Verify                         |
| ----------------------------------------------- | --------------------------------------------- | ----------------------------------------------- | --------------------------------------------------------------- |
| ![Spoof Guard](docs/screens/01-spoof-guard.png) | ![Fiat Drift](docs/screens/02-fiat-drift.png) | ![RateLock QR](docs/screens/03-ratelock-qr.png) | ![Airplane Verify](docs/screens/04-offline-airplane-verify.png) |

---

## How CoinGecko API Is Used (Zero API Keys in APK)

- **Zero Secrets in APK or Git**: All CoinGecko and GeckoTerminal requests route through the standalone serverless proxy in [`proxy/`](proxy/). No CoinGecko API keys are ever bundled into the Android APK.
- **Privacy-Preserving Proxy & Opt-In RPC Boundary**: `GET /api/v1/quote?mint=<SOL|Base58>&fiat=<USD|TWD|EUR|JPY|SGD>` strictly accepts only `mint` and `fiat` (any unexpected or duplicate query parameter returns `HTTP 400`). Recipient addresses, payment amounts, memos, and wallet public keys are never sent to the market proxy. Optional `.skr` domain and Seeker Genesis Token lookups query public Solana Mainnet RPC only when the user explicitly taps **Resolve .skr** or **Check .skr / SGT (RPC)**.
- **Endpoints Used**:
  - `GET /api/v3/simple/price` (live SOL & multi-fiat FX rates in USD/TWD/EUR/JPY/SGD with `include_last_updated_at=true`)
  - `GET /api/v3/onchain/networks/solana/tokens/{mint}?include=top_pools` (CoinGecko Demo/Pro when `COINGECKO_API_KEY` is configured on Vercel) with automatic keyless fallback to `https://api.geckoterminal.com/api/v2/networks/solana/tokens/{mint}?include=top_pools` (fetches token price + top Solana DEX pool TVL in 1 call).
  - In-flight request coalescing, 25s in-memory TTL cache, 3.5s upstream timeout, per-IP rate limiting, and `GET /api/v1/health`.
- **Visible Attribution**: Every market data view displays **Data provided by CoinGecko** linking to [https://www.coingecko.com/en/api](https://www.coingecko.com/en/api).

---

## How Solana Mobile Is Used

- **Official Scaffold**: Created with `npx solana-mobile@latest create --template expo-kit-wallet`.
- **Mobile Wallet Adapter (MWA)**: Uses `@wallet-ui/react-native-kit` (`useMobileWallet`) for `connect` and `signMessages`. Per MWA spec (`sign_messages`), `extractMwaSignature()` verifies the returned message prefix byte-for-byte against the canonical payload before extracting the trailing 64-byte Ed25519 signature.
- **Hermes Offline Ed25519 Verification**: Imports 32-byte Solana public keys as explicit `OKP/Ed25519` JWKs via `react-native-quick-crypto` (`globalThis.crypto.subtle`), tested end-to-end on the signed Hermes Release APK in Airplane Mode.
- **Seeker Ecosystem Hooks**: Integrates `@solana-mobile/skr-domain` (non-blocking `.skr` reverse resolution) and `@solana-mobile/skr-genesis-token` (honest `Seeker Genesis Verified` vs. `Non-Seeker / Emulator` indicator).

---

## 60-Second Judge Verification Guide (Android Phone or Emulator + Fake Wallet)

1. Install the signed Release APK (`LinkLock`, `com.gggodlin.linklock`) from GitHub Releases on any Android device or emulator with a Solana MWA wallet (or Fake Wallet).
2. **Instant Value (0 Wallet Required)**: On the **Guard** tab, tap **Spoof USDC** (catches fake lookalike mint) and **Fiat Drift** (shows live CoinGecko `JUP` USD value, `+23%+` budget drift alert, and `$1.3M+` Meteora top pool TVL).
3. **Test Real Android `ACTION_VIEW` Interception**:
   ```bash
   adb shell "am start -a android.intent.action.VIEW -d 'solana:vines1vzrYbzLMRdu58ou5XTby4qAqVRLmqo36NKPTg?amount=250&spl-token=FakeUSDCMint1111111111111111111111111111111&label=Invoice%20USDC&message=250%20USDC'"
   ```
   LinkLock launches directly with `INTERCEPTED VIA ANDROID ACTION_VIEW` and flags `SPOOF ALERT`.
4. **Sign Live Rate-Lock via MWA**: Open **RateLock**, tap **Connect MWA & Sign Rate-Lock** → authorize Fake Wallet → tap **Sign Offline-Verifiable Rate-Lock (MWA)** → approve `SIGN MESSAGE(S)`. LinkLock self-verifies the Ed25519 signature locally and renders the SVG QR.
5. **Prove 100% Offline Airplane-Mode Verification**: Turn **ON Airplane Mode**, tap **Verify Offline Now** → shows `[VALID]` (`0 network calls`), then tap **Tamper 1 Digit (Test)** → flips immediately to `[INVALID_SIGNATURE]`.

---

## Local Development & Build

### 1. Proxy (`proxy/`)

```bash
cd proxy
cp .env.example .env.local   # Optional: leave COINGECKO_API_KEY empty for keyless GeckoTerminal mode
npm install
npm run typecheck
PORT=18787 node dev-server.ts
```

Deploy `proxy/` independently to Vercel (`vercel --prod`), then set `EXPO_PUBLIC_LINKLOCK_PROXY_URL` to your deployed URL (live production proxy: `https://linklock-proxy.vercel.app`).

### 2. Mobile App (Root)

```bash
cp .env.example .env.local
npm install
npm run typecheck
npm test                     # 33 deterministic pure-TS core + proxy + Ed25519 vector tests
npm run lint:check
```

Build a standalone signed Release APK (keep signing keystore outside the repo in `~/.config/linklock/signing.properties` or `LINKLOCK_SIGNING_PROPS`):

```bash
EXPO_PUBLIC_LINKLOCK_PROXY_URL=https://linklock-proxy.vercel.app npx expo prebuild -p android --clean --no-install
cd android
EXPO_PUBLIC_LINKLOCK_PROXY_URL=https://linklock-proxy.vercel.app ./gradlew assembleRelease
```

---

## License

MIT — see [LICENSE](LICENSE).
