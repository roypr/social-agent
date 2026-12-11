# Project: Scheduled AI Social Media Content Agent

## 1. What is it?

A small, autonomous AI agent that researches relevant industry trends and generates social media content twice daily.

The agent uses a configurable brand profile to understand the organisation, its audience, tone and preferred subjects. It researches current topics, selects relevant opportunities, generates social media copy and accompanying images, and emails the finished content package.

The system does not publish directly to social media. All content is delivered for manual review and publication.

**Primary objective:** Build a practical proof of concept demonstrating scheduled, tool-using, persistent AI agent behaviour using Cloudflare Agents SDK.

## 2. Scope

### Included

- One persistent AI agent.
- Two scheduled executions per day.
- Configurable brand instructions.
- Trend and industry research.
- AI-based topic selection.
- Social media content generation.
- AI image generation.
- Object media storage (Cloudflare R2 or S3-compatible).
- Email delivery through user-provided SMTP credentials.
- Persistent history to avoid repetitive content.
- Basic execution logs and error handling.

### Excluded

- Web application or dashboard.
- User accounts and multi-user support.
- Direct social media publishing.
- Social media account integrations.
- Video generation.
- Multiple collaborating agents.
- Complex analytics and content performance tracking.
- Human approval interface.

## 3. Architecture

### Infrastructure

| Component | Technology | Responsibility |
|---|---|---|
| Agent runtime | Cloudflare Agents SDK | Persistent agent environment |
| Agent harness | Pi Durable / PiHarness | Model interaction, tool execution, retries and recovery |
| Scheduling | Agents SDK Scheduler | Two daily executions |
| AI model access | OpenRouter | Text and image generation |
| Trend research | Google Trends RSS + industry RSS | Discover current topics |
| Media storage | Cloudflare R2 or S3-compatible object store | Store generated images |
| Persistence | Agent SQLite storage | Instructions, history and execution records |
| Email | User-provided SMTP | Deliver generated content |
| Deployment | Cloudflare Workers | Host and execute the agent |

### Execution flow

1. Scheduler wakes the agent.
2. Agent loads its brand instructions and recent content history.
3. Agent collects current trends and industry information.
4. Agent evaluates topics for relevance and freshness.
5. Agent selects suitable topics.
6. Agent researches the selected topics.
7. Agent generates social media content.
8. Agent generates accompanying images.
9. Images are saved to the configured object store (R2 or S3-compatible).
10. Agent prepares an email containing captions, source references and media download links.
11. Agent sends the email through SMTP.
12. Agent records the execution result and goes idle.

## 4. Technology and implementation choices

### Cloudflare Agents SDK

Use the Agents SDK rather than implementing an agent loop manually.

The agent should have a persistent identity and access to its own storage, scheduling and tools.

Use the Pi harness integration to handle:
- Model interactions.
- Tool calling.
- Conversation/transcript management.
- Continuation and retries.
- Recovery after interrupted execution.

Pi Durable is experimental and PiHarness is beta. Pin compatible dependency versions and keep application-specific logic independent of the harness.

### OpenRouter

Use OpenRouter as the common model gateway.

Keep model identifiers configurable rather than hardcoding them throughout the application.

Initially configure:
- One capable text model for research and content generation.
- One image-generation model.
- Optional separate model for final content review.

The image model must support image generation through the selected OpenRouter endpoint.

### Trend research

Start with a small number of sources:

1. Google Trends India RSS:
   https://trends.google.com/trending/rss?geo=IN
2. Two or three selected industry RSS feeds.
3. Additional sources only when the initial implementation proves useful.

Do not treat general popularity as sufficient evidence of relevance.

The agent must consider:
- Relevance to the brand.
- Recency.
- Potential audience interest.
- Whether the subject offers a useful content angle.
- Whether similar content was recently generated.

Store source URLs and publication dates alongside research results.

### Storage

Use the agent's SQLite database for:
- Brand instructions.
- Previous topics.
- Generated content metadata.
- Execution history.
- Error records.

Use the configured object store for (R2 native binding, or any S3-compatible endpoint through `MEDIA_DRIVER=s3`):
- Generated images.
- Optional uploaded reference images.

Keep the bucket private. Generate temporary download URLs or provide an authenticated Worker download endpoint.

### Email

Use the SMTP server provided by the project owner.

Store credentials as Cloudflare Worker secrets:
- SMTP_HOST
- SMTP_PORT
- SMTP_USERNAME
- SMTP_PASSWORD
- SMTP_FROM
- SMTP_TO

Prefer SMTP submission over STARTTLS on port 587.

Cloudflare Workers support outbound TCP sockets and STARTTLS, but port 25 is blocked by default. Verify the chosen SMTP library's compatibility with the Workers runtime before implementation.

If SMTP compatibility becomes problematic, use an HTTP-based email API as a fallback.

## 5. Agent tools

Keep the initial toolset small.

| Tool | Responsibility |
|---|---|
| `get_brand_instructions` | Load the current brand profile |
| `get_recent_content` | Retrieve recently generated topics |
| `search_trends` | Collect current trends and RSS entries |
| `fetch_source` | Retrieve and extract relevant source material |
| `generate_image` | Generate an image through OpenRouter |
| `save_media` | Store generated media in the object store |
| `send_email` | Deliver the completed content package |

Tools should have clear input and output schemas.

The agent should not have unrestricted access to the internet, arbitrary file operations or social media accounts.

## 6. Configuration

Use a simple Markdown configuration file initially.

### `brand.md`

```markdown
# Brand profile

## Brand description
What the organisation does.

## Target audience
Who the content is intended for.

## Overall tone
Writing style and personality.

## Topics we cover
- Industry developments
- Educational content
- Practical advice
- Products and services

## Topics to avoid
Subjects and claims that should not be published.

## Content preferences
Preferred length, format and style.

## Social platforms
LinkedIn, Facebook, Instagram.

## Language
English.

## Additional instructions
Other relevant guidance.
```

The agent should load this configuration at the beginning of each execution.

Keep configuration separate from application code so it can be modified without changing the agent implementation.

## 7. Content output format

Each execution should produce approximately 2–3 content ideas.

Each content item should contain:

```json
{
  "topic": "Selected topic",
  "reason": "Why this topic is relevant",
  "sources": [
    {
      "title": "Source title",
      "url": "https://example.com/article",
      "published_at": "2026-12-07"
    }
  ],
  "platforms": {
    "linkedin": {
      "caption": "Post content",
      "hashtags": ["Example"]
    },
    "instagram": {
      "caption": "Post content",
      "hashtags": ["Example"]
    }
  },
  "image_prompt": "Description of the desired image",
  "image_key": "generated/content/image.png",
  "alt_text": "Image description"
}
```

The actual output schema should be validated before sending the email.

Each platform should receive appropriately adapted content rather than identical copy.

## 8. Step-by-step implementation

### Phase 1: Cloudflare agent setup

1. Create a Cloudflare Workers project.
2. Configure the Agents SDK.
3. Configure the Durable Object binding and SQLite-backed storage.
4. Install compatible Pi Durable and Pi AI dependencies.
5. Implement the agent class and PiHarness integration.
6. Deploy a basic agent that can receive a test instruction.
7. Verify persistent identity and storage.

**Acceptance test:** The same agent can be invoked repeatedly and retain its stored state.

### Phase 2: Scheduling

1. Implement the scheduled agent callback.
2. Register two recurring daily schedules.
3. Configure the intended timezone (Asia/Kolkata).
4. Ensure schedule registration is idempotent.
5. Add a manual test invocation mechanism for development.
6. Record execution start and completion times.

Suggested schedule:
- 09:00 IST
- 17:00 IST

**Acceptance test:** Both scheduled executions run at the intended local times, including after agent eviction or restart.

### Phase 3: Brand configuration and memory

1. Add `brand.md` to the project configuration.
2. Implement `get_brand_instructions`.
3. Add persistent execution history.
4. Implement `get_recent_content`.
5. Store previously selected topics and content dates.
6. Include recent history in the agent's context.

**Acceptance test:** Changing brand instructions affects subsequent generations. Recently generated topics can be retrieved and considered when generating new content.

### Phase 4: Trend research

1. Implement Google Trends RSS collection.
2. Add configurable industry RSS feeds.
3. Extract titles, URLs, dates and summaries.
4. Implement `search_trends`.
5. Implement `fetch_source`.
6. Ask the agent to evaluate relevance and select suitable topics.
7. Preserve source references in the final output.

**Acceptance test:** The agent can collect real sources, reject irrelevant trends and select topics with traceable references.

### Phase 5: Content generation

1. Configure OpenRouter credentials.
2. Implement the text-model integration.
3. Define the content output schema.
4. Generate 2–3 content ideas.
5. Generate platform-specific captions and hashtags.
6. Validate the structured output.
7. Add a final quality-review step.

Quality checks should cover:
- Brand tone.
- Relevance.
- Unsupported factual claims.
- Repetitive content.
- Platform suitability.
- Source traceability.

**Acceptance test:** The generated output follows the configured brand instructions and conforms to the expected schema.

### Phase 6: Image generation and storage

1. Configure the selected image model.
2. Implement `generate_image`.
3. Generate images from the content-specific prompts.
4. Retrieve image data.
5. Upload images to the object store using `save_media`.
6. Store object keys and metadata.
7. Generate temporary download links.

**Acceptance test:** Generated images can be retrieved from the private object store through valid download links.

### Phase 7: SMTP email delivery

1. Configure SMTP credentials as Worker secrets.
2. Implement `send_email`.
3. Create a simple HTML email template.
4. Include content captions, hashtags and source references.
5. Include image previews where practical.
6. Include media download links.
7. Send the completed package.
8. Record delivery errors and retry transient failures.

**Acceptance test:** A complete content package arrives in the configured inbox and all media links work.

### Phase 8: Integration and reliability

1. Connect all tools to the agent.
2. Configure a maximum number of model/tool turns.
3. Set API timeouts and retry limits.
4. Prevent duplicate execution for the same scheduled occurrence.
5. Handle partial failures without losing completed content.
6. Add structured logs.
7. Deploy the complete agent.

**Acceptance test:** A complete scheduled execution can run from research through email delivery without manual intervention.

## 9. Testing guide

### A. Unit testing

Test individual tools independently.

| Test | Expected result |
|---|---|
| RSS parser | Extracts valid feed entries |
| Trend filtering | Rejects irrelevant entries |
| Source fetcher | Returns usable source information |
| Brand loader | Returns current instructions |
| History lookup | Returns recent topics |
| Content validator | Rejects malformed output |
| Image storage | Uploads and retrieves media |
| SMTP sender | Delivers a test email |

### B. Agent behaviour testing

Run the agent manually with test instructions.

Test cases:

1. Generate content from a set of supplied trends.
2. Give it irrelevant trends and verify that it rejects them.
3. Change the brand tone and generate again.
4. Supply a topic already covered recently and check whether it avoids repetition.
5. Provide a source with insufficient information and check whether it avoids unsupported claims.
6. Force an image-generation failure and check how it handles the error.
7. Force a temporary model API failure and verify retries.
8. Verify that the agent stops after reaching its configured execution budget.

### C. Integration testing

Run a complete execution:

- Collect trends.
- Select topics.
- Research sources.
- Generate content.
- Generate images.
- Save images to the configured object store.
- Send the email.
- Verify the download links.
- Verify execution history.

### D. Scheduling and recovery testing

1. Test the scheduled callback manually.
2. Verify the actual recurring schedule.
3. Restart or evict the agent during an execution.
4. Verify recovery behaviour.
5. Check that a completed email is not sent again because of a retry.
6. Verify that a failed execution does not prevent the next scheduled run.

### E. Cost and resource testing

Record for each execution:
- Model identifiers.
- Input and output token usage.
- Image generation usage and cost.
- Number of research requests.
- Number of tool calls.
- Total execution duration.
- Failure and retry counts.

Set reasonable execution limits to prevent runaway model usage.

## 10. Deliverables

1. Cloudflare Workers project source code.
2. Cloudflare Agents SDK implementation.
3. Pi harness integration.
4. Brand configuration template.
5. Trend research tools.
6. OpenRouter integration.
7. Object storage integration (R2 or S3-compatible).
8. SMTP email integration.
9. Deployment instructions.
10. Testing guide and sample execution logs.

## 11. Definition of completion

The proof of concept is complete when:

- One persistent agent runs on Cloudflare.
- It executes twice daily on schedule.
- It retrieves relevant current information.
- It independently selects topics and produces social media content.
- It generates accompanying images.
- It stores images in the configured object store.
- It emails a complete content package.
- It retains sufficient history to avoid obvious repetition.
- It can recover from ordinary transient failures.
- It requires no web interface or manual intervention during normal execution.

**Design principle:** Build one useful agent, not an entire social media management platform. Keep the implementation small, observable and easy to extend.