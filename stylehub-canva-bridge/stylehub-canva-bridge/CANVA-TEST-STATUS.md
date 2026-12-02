# Canva live test results

App: my dashboard app
App ID: AAHAAEIqK1A
Version: 1 (Draft)
Distribution: Public
Design Editor: enabled
Development URL: http://localhost:8080/
CORS origin: https://app-aahaaeiqk1a.canva-apps.com

Enabled: canva:design:content:read, canva:design:content:write, canva:asset:private:read, canva:asset:private:write.
Brand Kit and Brand Template scopes are disabled.

## Passed live
- Existing app opens inside Canva using the development server.
- Official sample image uploads to Canva's media library.
- Single sample image inserts into the preview design.
- Three sample images upload and insert sequentially on a Whiteboard page.
- Whiteboard canvas accessibility content contains three distinct image elements; app reports 3 images inserted.

Test design: https://www.canva.com/design/DAHUmKZP8o0/uTJWd41OrPD7dGuHwDhj3w/edit
Page 1: single-image test (800 x 600).
Page 2: Whiteboard with the three-image batch.

## Fix made during live testing
Canva rejected explicit positioning without all four box dimensions. The bridge now reads the image's natural dimensions and supplies top, left, width and height while preserving its aspect ratio.

## Still pending
Actual StyleHub/R2 image: need the image URL.
Backend communication and JWT verification: need the agreed endpoint.
Pending-placement workflow: API contract not yet supplied.

The test design is a new test artifact. No existing user board was modified. The app remains a draft and has not been submitted or published.

Backend test URL configured: https://navigably-pulverisable-rosalia.ngrok-free.dev/
Test request: POST / with Canva user JWT in Authorization and JSON body containing designToken. Live request not yet verified; browser reload/reconnection timed out.
Direct unauthenticated HTTPS probe failed at TLS handshake. Updated production build passed. Successful backend communication remains unverified.
