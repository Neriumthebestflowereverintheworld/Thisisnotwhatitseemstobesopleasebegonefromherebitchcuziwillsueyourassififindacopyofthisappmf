// Registers the bot's global slash commands.
// Usage: DISCORD_BOT_TOKEN=... node scripts/register.mjs
// (Reads the token from the environment, or from .dev.vars when present.)

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));

function readDevVars() {
  try {
    const raw = readFileSync(path.join(here, "..", ".dev.vars"), "utf-8");
    const vars = {};
    for (const line of raw.splitlines ?? raw.split("\n")) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*"?([^"\n]*)"?\s*$/);
      if (m) vars[m[1]] = m[2];
    }
    return vars;
  } catch {
    return {};
  }
}

const token = process.env.DISCORD_BOT_TOKEN ?? readDevVars().DISCORD_BOT_TOKEN;
const applicationId = process.env.BOT_APPLICATION_ID ?? "1462731846218416179";
if (!token) {
  console.error("DISCORD_BOT_TOKEN is required (env or discord-bot/.dev.vars)");
  process.exit(1);
}

const commands = [
  {
    name: "announce",
    description: "Broadcast a message to Neritium users in-app",
    default_member_permissions: "8", // Administrator only
    options: [
      {
        name: "message",
        description: "The announcement text",
        type: 3,
        required: true,
        max_length: 2000,
      },
      {
        name: "title",
        description: "Short headline (optional)",
        type: 3,
        required: false,
        max_length: 120,
      },

    ],
  },
];


const res = await fetch(
  `https://discord.com/api/v10/applications/${applicationId}/commands`,
  {
    method: "PUT",
    headers: {
      authorization: `Bot ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(commands),
  },
);
if (!res.ok) {
  console.error("register failed:", res.status, (await res.text()).slice(0, 300));
  process.exit(1);
}
const list = await res.json();
console.log(`registered ${list.length} slash commands`);
