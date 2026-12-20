# Brand profile

<!--
This is the brand profile the agent writes for. Fill in every section below
before the first run: the agent is only as specific as this file.

How to fill it in:
- Keep the nine `##` headings and their exact wording. The parser matches the
  heading text, so a renamed heading is silently ignored.
- Replace each comment with the real content for your brand. Comments are
  stripped before the profile reaches the model, so it is safe to leave them,
  but the empty section still means the agent knows nothing about that part.
- Bullet lists are read item by item (Topics we cover, Topics to avoid). Every
  other section is read as plain prose; Platform guidance is split by its
  `###` platform headings.
- Only the guidance for the platforms a run generates reaches the model, and
  empty sections are left out of its instructions. `GET /brand` shows exactly
  what a run would receive.

Use the language your audience uses. Facts written here are treated as true and
may be reused in posts, so do not put guesses or aspirations in this file.
-->

## Brand description

<!--
One paragraph, 3-6 sentences: what the organisation does, who it serves and what
makes it different. Start with the name, because the first sentence of this
section introduces the brand in the agent's instructions. Include the website or
product names you are happy to see in a post.
-->

## Target audience

<!--
The people the posts are written for: role, company size, industry and technical
level, plus what they are worried about. One paragraph per segment is fine; say
which is primary and which is secondary. Describe real people ("a retail store
owner with three outlets") rather than a market segment ("SMBs").
-->

## Overall tone

<!--
One paragraph on how the brand sounds: formal or plain-spoken, confident or
warm, short sentences or long, first person ("we") or third person. Then list
the words and phrases to avoid (hype, jargon, competitor bait). Say how claims
and hype should be handled, for example "state the limit of a technology in the
same breath as the benefit".
-->

## Topics we cover

<!--
Bullet list, 4-8 lines, one topic per line. What the agent should look for in the
news and write about. Be concrete: "AI tools for small retailers" beats
"technology". These lines also become the keywords used to score trend
relevance, so use the words your audience would search for.
-->

## Topics to avoid

<!--
Bullet list, one subject per line, of anything that must never appear: politics,
religion, medical or legal advice, competitor criticism, confidential client
work, claims you cannot support. Entries are matched as phrases against trend
headlines and post topics, so write the words that would actually appear.
-->

## Content preferences

<!--
How a package is written, for every platform: how many ideas per package, which
angles to rotate between, how a post should open, and the image style. The agent
follows this literally, so use numbers instead of adjectives. Mention what must
stay out of the post body (links, emojis, prices). Platform-specific length and
format rules belong under Platform guidance below — not here, because this
section reaches the model on every run.
-->

## Platform guidance

<!--
One subsection per platform, using the exact headings LinkedIn, Facebook and
Reddit. Guidance here is only sent to the model when that platform is enabled for
the run (the PLATFORMS environment variable), so write what you want for each
platform without worrying about the others. An unsupported heading is rejected.
Platforms you leave out simply carry no platform-specific rules.
-->

### LinkedIn

<!--
Length, structure and hashtag rules for LinkedIn, for example "90-160 words,
hook line, 2-3 short paragraphs, at most 3 hashtags". Numbers beat adjectives.
-->

### Facebook

<!--
Length, structure and hashtag rules for Facebook.
-->

### Reddit

<!--
Length, structure and hashtag rules for Reddit, including the subreddit voice
and anything a self-post should never contain.
-->

## Language

<!--
Language, spelling and units used in posts, in one or two sentences. For
example: "English with British spelling and idiom. Prices in GBP."
-->

## Additional instructions

<!--
Anything that does not fit the sections above: sourcing rules, how to treat
supplied build notes, compliance constraints, what to do when little of the news
is relevant. Short imperative lines work best.
-->
