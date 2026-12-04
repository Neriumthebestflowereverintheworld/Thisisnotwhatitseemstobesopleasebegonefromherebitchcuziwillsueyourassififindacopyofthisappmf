// Bundle entry: the Discord bot worker plus the durable object classes it
// binds (gateway presence, voice bridge).
export { default } from "../../discord-bot/src/index";
export { GatewayDO } from "../../discord-bot/src/gateway";
export { VoiceBridgeDO } from "../../discord-bot/src/bridge";
