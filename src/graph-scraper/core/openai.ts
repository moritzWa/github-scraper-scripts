import dotenv from "dotenv";
import OpenAI from "openai";
import { recordLlm, recordWebSearchTool } from "../../utils/usage.js";

dotenv.config();

if (!process.env.OPENAI_API_KEY) {
  console.error(
    "OpenAIError: The OPENAI_API_KEY environment variable is missing or empty; " +
      "either provide it, or instantiate the OpenAI client with an apiKey option, " +
      "like new OpenAI({ apiKey: 'My API Key' })."
  );
  // Potentially throw an error here or exit, depending on desired behavior
  // For now, we'll log and proceed, which might lead to runtime errors if the key is truly needed immediately.
}

// Record token usage of every call for cost reporting by reading a clone of each response.
const trackedFetch = async (url: any, init?: any) => {
  const res = await fetch(url, init);
  const u = String(url);
  if (res.ok && /\/(chat\/completions|responses)$/.test(u)) {
    res.clone().json().then((j: any) => {
      recordLlm(j?.model ?? "gpt-4o", j?.usage?.prompt_tokens ?? j?.usage?.input_tokens ?? 0, j?.usage?.completion_tokens ?? j?.usage?.output_tokens ?? 0);
      if (u.endsWith("/responses")) recordWebSearchTool();
    }).catch(() => {});
  }
  return res;
};

const openai = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY, // This will be undefined if not set, OpenAI constructor handles it
  fetch: trackedFetch as any,
});

export default openai;
