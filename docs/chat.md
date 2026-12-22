# Chat in the web panel

Managers, testers and developers can ask about projects in plain language, without Claude
Code: "What needs attention today?", "Is the checkout problem on the shop fixed?", "Where
do we still run Next.js below 15?". The answer appears as it is written, in the language of
the question, with links to the incidents and projects it mentions.

## Turning it on

The chat is off until `peregrine.yaml` has an `ai.chat` section:

```yaml
# peregrine.yaml
ai:
  apiKey: ${secret:ANTHROPIC_API_KEY}
  chat:
    effort: low # default; low, medium, high, xhigh or max
    perAnswerUsd: 0.5 # default: an answer stops once it has cost this much
    monthlyUsd: 20 # default: no answer starts once the month's chats have cost this much
    maxToolCalls: 15 # default, per answer
    retentionDays: 30 # default: conversations are deleted this long after their last message
```

An empty section (`chat: {}`) uses the defaults. The model and its pricing are those of the
[AI analysis](ai.md); the budgets are separate, so chatting never uses up the budget for
incidents.

The panel also needs the address of the central service in `PEREGRINE_API_URL`. The Compose
files set it. Without the section, the API key or the address, the panel has no Chat page.

## What it can do

- Answer from the read-only tools of Peregrine's [MCP server](mcp.md): projects and owners,
  incidents with logs and analyses, vulnerabilities, inventory and project skills. It does
  not use the projects' own MCP servers.
- Read attachments: up to 5 files of at most 5 MB each with a question, chosen, dropped or
  pasted. It takes images, PDFs and UTF-8 text such as logs, CSV and JSON (up to 200,000
  characters). Large images are scaled down first. Word and Excel files need to be saved as
  PDF or CSV.
- Draw charts of incidents over time, the load of servers or a comparison of projects. Each
  shows its values on hover and as a table.
- Stop an answer, ask again, edit an earlier question (which replaces what came after it)
  and copy an answer.
- Keep a person's conversations, with names they can change, until they delete them or
  `retentionDays` pass.

It changes nothing: it cannot acknowledge incidents, write to Jira or send messages.

## Who sees what

- A person can ask about the projects they see in the panel: those they own or view, or all
  with `access: all` (see [configuration.md](configuration.md#who-sees-a-project)). Every
  question checks this again. Earlier conversations stay with their person, also after they
  lose access to a project the answers mention.
- Projects with `ai.enabled: false` are left out: their data does not reach the AI provider.
- The panel shows a conversation only to its person. It is stored in Peregrine's database,
  where an administrator can read it.
- Questions and tool results are masked before they reach the model
  (see [ai.md](ai.md#secrets-and-personal-data-stay-in)). Questions are stored masked too.
- **Images and PDFs cannot be masked** and reach the AI provider as they are; the panel says
  so when one is attached. Text files are masked before they are stored.
- Attachments belong to their person and are deleted with their conversation. One that was
  never sent with a question is deleted after a day.
- Only links to incidents and projects in the panel work in an answer, and images are left
  out. A log line that tricks the model cannot make it send data to another site.

Later questions in a conversation send its attachments again: the newest 20, up to 30 MB.
When reading them alone would cost more than `perAnswerUsd`, nothing is sent and the panel
says that the answer reached its cost limit. With the default model and limit that is about
100,000 tokens, or some 30 to 60 pages of PDF.

The cost of each answer is kept in `chat_usage` after its conversation is deleted, so the
monthly budget holds.

## API

The panel passes requests to the central service with the person's token
(`Authorization: Bearer pgp_...`).

| Request                             | Effect                                                                                |
| ----------------------------------- | ------------------------------------------------------------------------------------- |
| `GET /v1/chat`                      | Whether the chat is on, and its projects                                              |
| `GET /v1/chat/conversations`        | The person's conversations                                                            |
| `GET /v1/chat/conversations/:id`    | One conversation with its messages                                                    |
| `PATCH /v1/chat/conversations/:id`  | Renames it (`{"title": "..."}`)                                                       |
| `DELETE /v1/chat/conversations/:id` | Deletes it                                                                            |
| `POST /v1/chat/files?name=...`      | Stores a file for the next question (`application/octet-stream`) and returns its `id` |
| `GET /v1/chat/files/:id`            | The content of a file                                                                 |
| `POST /v1/chat/answers`             | Answers a question as server-sent events: `start`, `tool`, `text`, `end`              |

`POST /v1/chat/answers` takes `text` and optionally `conversationId`, `replaces` (the id of
the question to replace), `project`, `files` (ids of uploaded files) and `timeZone`. Closing the connection stops the answer;
what was written so far is stored. A person gets one answer at a time.

A chart is a fenced block with the language `chart` and a JSON object in the answer's
Markdown.

A reverse proxy in front of the panel must not buffer the answers; the responses ask nginx
for that with `X-Accel-Buffering: no`. It must also accept uploads of 5 MB (in nginx,
`client_max_body_size 6m`).
