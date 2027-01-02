import { pageOperator } from "@/server/auth/owner";
import VoiceDemo from "./VoiceDemo";

export const dynamic = "force-dynamic";

export default async function VoicePage() {
  await pageOperator("/voice");
  return <VoiceDemo />;
}
