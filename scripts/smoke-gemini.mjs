#!/usr/bin/env node
/**
 * Optional manual smoke test for Gemini API (`npm run smoke:gemini`).
 * DO NOT run in CI or automated tests.
 *
 * Usage (PowerShell):
 *   $env:GEMINI_API_KEY="AIzaSy..."; npm run smoke:gemini
 */
import { GoogleGenAI } from '@google/genai';

const apiKey = process.env.GEMINI_API_KEY;
if (!apiKey) {
  console.error('Error: Variabel lingkungan GEMINI_API_KEY belum diatur.');
  console.error('Contoh PowerShell: $env:GEMINI_API_KEY="AIza..."; npm run smoke:gemini');
  process.exit(1);
}

const model = process.env.GEMINI_MODEL || 'gemini-2.5-flash';
const ai = new GoogleGenAI({ apiKey });

const sampleChunk = `[p1] Struktur Data Stack (Tumpukan)
Stack adalah struktur data linier yang mengikuti prinsip LIFO (Last In, First Out).
Operasi utama:
- push(x): menambahkan elemen x ke puncak stack, kompleksitas O(1).
- pop(): menghapus dan mengembalikan elemen puncak stack, kompleksitas O(1).`;

async function main() {
  console.log(`Mengirim 1 chunk kecil ke model "${model}"...`);
  const response = await ai.models.generateContent({
    model,
    contents: [{ role: 'user', parts: [{ text: sampleChunk }] }],
    config: {
      systemInstruction:
        'You compress study material into dense knowledge nodes. Return JSON with a "nodes" array.',
      responseMimeType: 'application/json',
      maxOutputTokens: 500,
      temperature: 0.1,
    },
  });

  console.log('Respons JSON:');
  console.log(response.text);
  console.log('Usage Metadata:', response.usageMetadata);
}

main().catch((err) => {
  console.error('Smoke test gagal:', err);
  process.exit(1);
});

