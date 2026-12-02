# StyleHub Canva bridge — development handoff

Based on the official canva-sdks/canva-apps-sdk-starter-kit. This is an SDK test bridge, not a completed StyleHub integration.

## Run
Use Node 24 as recommended by .nvmrc (package.json also accepts Node 22). Run npm install, then npm start. Use the existing Developer Portal app "my dashboard app". Do not create another app. Set its Development URL to http://localhost:8080 and preview inside Canva. Configure CANVA_APP_ID and CANVA_APP_ORIGIN locally in .env once the existing App ID is known.

## Tests
The interface contains single-image and three-image tests. The latter awaits each upload and insertion and places images across a row. Buttons are locked during a test. Failed tests stop; inserted images remain. Re-running a test intentionally inserts new copies.

For a real R2 test, configure stylehubImage in src/intents/design_editor/config.ts with url, thumbnailUrl, MIME type, altText and accurate aiDisclosure. URLs must be HTTPS and downloadable by Canva. Remove signed URLs before sharing source.

Configure backendTestUrl only after agreeing on a temporary endpoint. The test sends POST with Authorization: Bearer <fresh Canva user JWT>, Content-Type: application/json and body { designToken: <fresh Canva design JWT> }. A 2xx only proves that the backend accepted the request; backend verification must be independently checked.

## FastAPI developer requirements
Verify JWT signatures using the app JWKS https://api.canva.com/rest/v1/apps/YOUR_APP_ID/jwks. Select the matching kid, restrict allowed algorithms, validate expiry and audience, and require userId and brandId on the user token and designId on the design token. Cache JWKS. Reject invalid tokens. Link the verified Canva identity to the authorized StyleHub account.

Allow the exact CORS origin https://app-<lowercase-app-id>.canva-apps.com, Authorization and Content-Type, required methods and OPTIONS preflight. CORS is not authentication.

No pending-placement endpoint or current StyleHub API route is assumed. Agree on the contract after the tests work. Scope requests by user, team and verified current design. Compare against the selected destination. Track per-asset completion and ambiguous failures to prevent blind duplicate retries. The SDK edits the current open design; it does not remotely select a design by ID.

## Portal and live acceptance status
See CANVA-TEST-STATUS.md for verified portal settings and live results. App ID: AAHAAEIqK1A. App launch, sample upload, single insertion and a three-image batch on a Whiteboard page passed. Real R2 image and backend tests remain pending URLs.

## Security and delivery
No access tokens, client secrets or R2 credentials are required in frontend source. .env, node_modules and Git history are excluded from the delivery ZIP. Dependency audit findings from the upstream starter require review before production release. Do not run automatic breaking dependency upgrades without reviewing them.

## Local validation completed
TypeScript check passed. Both focused tests passed: stop/report partial batch failure; block unsupported-design insertion. Production build passed (app.js approximately 1.12 MB). Development server runs at http://localhost:8080. These checks do not establish live Canva insertion or FastAPI authentication.

