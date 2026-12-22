export { type Audience, audienceFor, type Recipient } from './audience.js';
export { type Channel, type OutgoingMessage, PermanentDeliveryError } from './channel.js';
export {
  createDiscordChannel,
  type DiscordChannelOptions,
  discordPayload,
  escapeDiscord,
} from './discord.js';
export { createEmailChannel, type EmailChannelOptions } from './email.js';
export {
  type IncidentSnapshot,
  type MessageContent,
  type NotificationKind,
  renderIncidentMessage,
} from './message.js';
export {
  createSlackChannel,
  escapeSlack,
  type SlackChannelOptions,
  slackPayload,
} from './slack.js';
export {
  createTeamsChannel,
  parseTeamsRecipient,
  type TeamsChannelOptions,
  type TeamsMention,
  teamsPayload,
  teamsRecipient,
} from './teams.js';
