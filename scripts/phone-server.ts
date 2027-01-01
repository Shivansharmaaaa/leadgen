import { createPhoneServer } from "@/server/voice/phone/server";

/**
 * The real-time phone line: the websocket Twilio streams calls to. Run it
 * beside the app, and point PHONE_STREAM_URL at its public wss:// address.
 *
 *   npm run phone
 */
const port = Number(process.env.PHONE_WS_PORT) || 3101;
if (!process.env.TWILIO_AUTH_TOKEN) {
  console.error("✗ TWILIO_AUTH_TOKEN is not set: no call could prove it came from Twilio.");
  process.exit(1);
}
createPhoneServer().listen(port, () => console.log(`[phone] listening on :${port}`));
