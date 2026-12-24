import Link from 'next/link'
import RaHeader from '@/components/ra/RaHeader'
import RaFooter from '@/components/ra/RaFooter'
import CodeTabs from '@/components/ra/CodeTabs'
import DeveloperApiSection from '@/components/DeveloperApiSection'
import ReferralCapture from '@/components/ra/ReferralCapture'
import VoiceStudioLink from '@/components/ra/VoiceStudioLink'
import VoiceCloningDocs from '@/components/ra/VoiceCloningDocs'
import ConsentVoiceCloningDocs from '@/components/ra/ConsentVoiceCloningDocs'
import publish from '../../content/publish.json'
import { isPublished } from '@/lib/seoLibrary/publish'
import { RA_REGISTRY, RA_LIVE_LANGUAGE_ROWS, RA_VOICE_COUNTS } from '@/content/readaloudFacts'
import { LAUNCH_FLAGS, OFFERED_FEATURES, UNAVAILABLE_COPY } from '@/content/launchFlags'
import { ELEVENLABS_PRICES, READALOUD_PRICES } from '@/content/migrationPrices'
import { formatUsd } from '@/lib/migrationCalc'

// Wording that depends on a switch that is off by default in the service (see src/content/launchFlags.ts).
const ONE_KEY = LAUNCH_FLAGS.oneKeyEverywhere
const CLONE_EL = LAUNCH_FLAGS.elevenLabsInstantClone
const DESIGN = OFFERED_FEATURES.voiceDesign
const STUDIO = OFFERED_FEATURES.customVoiceStudio

// An /integrations page is linked from here only once it is listed in src/content/publish.json (the same list that decides what is indexed).
const integrationHref = (slug: string): string | null => (isPublished(publish as { published: string[] }, 'integration', slug) ? `/integrations/${slug}` : null)
const integrationLink = (slug: string, label: string) => {
  const href = integrationHref(slug)
  return href ? <> See the <Link href={href} style={{ textDecoration: 'underline' }}>{label}</Link> page for what was tested and what was not.</> : null
}

export const metadata = {
  title: 'Voice API - ReadAloud AI',
  description: 'Text-to-speech API with an OpenAI-compatible endpoint, WebSocket streaming, and Pipecat and LiveKit plugins. Get a key and start in minutes.',
  alternates: { canonical: 'https://readaloudai.org/developers' },
}

export default function DevelopersPage() {
  return (
    <div className="ra">
      <ReferralCapture />
      <RaHeader />
      <main>
        <section className="ra-hero" style={{ paddingBottom: 32 }}>
          <div className="ra-wrap">
            <h1 style={{ maxWidth: '16ch' }}>Voice API</h1>
            <p className="ra-lede">
              Use the <a href="#openai-compatible" style={{ textDecoration: 'underline' }}>OpenAI-compatible endpoint</a> with any OpenAI SDK, add speech to a <a href="#integrations" style={{ textDecoration: 'underline' }}>Pipecat or LiveKit</a> voice agent, stream over a WebSocket, or transcribe recordings with batch <a href="#speech-to-text" style={{ textDecoration: 'underline' }}>speech to text</a>. Get a key below, then follow the calls. Every account starts with free credits.
            </p>
            <p style={{ marginTop: 12 }}>Using Claude, Cursor or VS Code? <Link href="/developers/mcp" style={{ textDecoration: 'underline' }}>Connect our MCP server</Link> with one URL instead.</p>
            <VoiceStudioLink />
          </div>
        </section>

        <section className="ra-section" id="get-started" style={{ paddingTop: 40 }}>
          <div className="ra-wrap ra-narrow" style={{ maxWidth: 760 }}>
            <h2>Get your API key</h2>
            <p className="ra-lede" style={{ marginBottom: 24 }}>Sign in, create a key, and it works straight away.</p>
            <div className="ra-dark-panel"><DeveloperApiSection /></div>
            <p className="ra-small" id="free-credits" style={{ marginTop: 16 }}>
              <b>Free credits.</b> Every account gets a one-time grant of free credits (worth $0.10, about 10,000 characters of speech), shared across speech, transcription, dubbing{DESIGN ? ', voice conversion and voice design' : ' and voice conversion'}. Long jobs use more credits than short ones. When they run out those tools return <code>402</code> until you add a payment method; after that you pay as you go. Accounts without a payment method can hold one active API key. The free credits are one capped pool per account, shared across all of your keys (creating or revoking a key does not reset it), and they are used up first. Voice cloning and music generation always need a payment method.
            </p>
          </div>
        </section>

        <section className="ra-section" id="openai-compatible">
          <div className="ra-wrap ra-narrow ra-ref" style={{ maxWidth: 820 }}>
            <h2>OpenAI-compatible API</h2>
            <p className="ra-lede" style={{ marginBottom: 16 }}>
              <code>POST https://api.readaloudai.org/v1/audio/speech</code> accepts the OpenAI <code>audio.speech.create</code> request. OpenAI SDKs, Open WebUI, LiteLLM and other tools that take an OpenAI base URL work by changing only the base URL and the key. Auth is <code>Authorization: Bearer &lt;your key&gt;</code>, the same <code>rtts_</code> key as the rest of this page.
            </p>

            <p className="ra-small" style={{ marginBottom: 16 }}>Earlier voice and engine names keep working as aliases.</p>

            <h3>Python (openai)</h3>
            <pre style={{ overflowX: 'auto' }}><code>{`# pip install openai
import os
from openai import OpenAI

client = OpenAI(
    base_url="https://api.readaloudai.org/v1",
    api_key=os.environ["READALOUD_API_KEY"],
)

with client.audio.speech.with_streaming_response.create(
    model="tts-1",             # accepted and ignored; the voice decides
    voice="readaloud-default",     # OpenAI names such as "alloy" map to this
    input="Hello from ReadAloud.",
    response_format="mp3",
) as response:
    response.stream_to_file("hello.mp3")`}</code></pre>

            <h3>JavaScript / TypeScript (openai)</h3>
            <pre style={{ overflowX: 'auto' }}><code>{`// npm install openai
import fs from 'node:fs'
import OpenAI from 'openai'

const client = new OpenAI({
  baseURL: 'https://api.readaloudai.org/v1',
  apiKey: process.env.READALOUD_API_KEY,
})

const res = await client.audio.speech.create({
  model: 'tts-1',              // accepted and ignored; the voice decides
  voice: 'readaloud-default',      // OpenAI names such as 'alloy' map to this
  input: 'Hello from ReadAloud.',
  response_format: 'mp3',
})
fs.writeFileSync('hello.mp3', Buffer.from(await res.arrayBuffer()))`}</code></pre>

            <h3>curl</h3>
            <pre style={{ overflowX: 'auto' }}><code>{`curl -f --show-error https://api.readaloudai.org/v1/audio/speech \\
  -H "Authorization: Bearer $READALOUD_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"model":"tts-1","voice":"readaloud-default","input":"Hello from ReadAloud.","response_format":"mp3"}' \\
  --output hello.mp3`}</code></pre>
            <p style={{ marginTop: 12 }}>Run <code>export READALOUD_API_KEY=your_key</code> first; an empty key returns <code>401</code>.</p>

            <h3>Supported fields</h3>
            <div className="ra-table-wrap" style={{ marginTop: 8 }}>
              <table className="ra-table">
                <thead><tr><th>Field</th><th>Behaviour</th></tr></thead>
                <tbody>
                  <tr><td><code>input</code></td><td>Required, up to 5,000 characters.</td></tr>
                  <tr><td><code>voice</code></td><td>Use <code>readaloud-default</code>. The OpenAI stock names (<code>alloy</code>, <code>ash</code>, <code>ballad</code>, <code>coral</code>, <code>echo</code>, <code>fable</code>, <code>nova</code>, <code>onyx</code>, <code>sage</code>, <code>shimmer</code>, <code>verse</code>, <code>marin</code>, <code>cedar</code>) all map to <code>readaloud-default</code>, so they sound the same. Any other value is a ReadAloud voice id from <code>GET /v1/voices</code>, or <code>custom:&lt;id&gt;</code> for a voice you cloned (the {RA_REGISTRY.phrase.liveExtraLanguages} {RA_REGISTRY.phrase.liveBetaPrefix}voices are ordinary voice ids too; see Languages below). An unknown voice returns <code>404</code>.</td></tr>
                  <tr><td><code>model</code></td><td>Accepted and ignored. The voice decides how the audio is made.</td></tr>
                  <tr><td><code>response_format</code></td><td><code>mp3</code> (default, 24 kHz), <code>opus</code> (48 kHz, Ogg), <code>wav</code> (24 kHz) or <code>pcm</code> (24 kHz, 16-bit, mono). <code>aac</code> and <code>flac</code> return <code>400</code>.</td></tr>
                  <tr><td><code>speed</code></td><td>0.25 to 4.0.</td></tr>
                  <tr><td><code>instructions</code>, <code>stream_format</code></td><td>Accepted and ignored.</td></tr>
                </tbody>
              </table>
            </div>
            <p style={{ marginTop: 12 }}>Audio is streamed as it is produced, except <code>wav</code>, which is returned whole.</p>

            <h3>Not supported</h3>
            <ul>
              <li><code>aac</code> and <code>flac</code> output (<code>400</code>).</li>
              <li><code>instructions</code> (voice style prompts) is ignored.</li>
              <li>The OpenAI Realtime API.</li>
              <li><code>GET /v1/models</code> in OpenAI&rsquo;s shape. It returns a different list, so do not rely on it to discover models.</li>
            </ul>

            <h3>Errors, billing and limits</h3>
            <p>Errors use the OpenAI shape, so SDK error handling works unchanged:</p>
            <pre style={{ overflowX: 'auto' }}><code>{`{"error":{"message":"response_format must be one of: mp3, opus, wav, pcm (aac and flac are not supported)","type":"invalid_request_error","param":"response_format","code":"invalid_value"}}`}</code></pre>
            <ul style={{ marginTop: 12 }}>
              <li><code>400</code> a missing or invalid field, an unsupported <code>response_format</code>, a <code>speed</code> outside 0.25 to 4.0, or input over 5,000 characters.</li>
              <li><code>401</code> the key is missing, invalid or revoked.</li>
              <li><code>402</code> the free allowance is used up. Add a payment method.</li>
              <li><code>404</code> unknown voice.</li>
              <li><code>429</code> the service is at capacity. Retry with a short backoff.</li>
            </ul>
            <p style={{ marginTop: 12 }}>Billing, the free allowance and concurrency limits are the same as for every other text-to-speech route on this page.</p>
          </div>
        </section>

        <section className="ra-section" id="integrations">
          <div className="ra-wrap ra-narrow ra-ref" style={{ maxWidth: 820 }}>
            <h2>Integrations</h2>
            <p className="ra-lede" style={{ marginBottom: 16 }}>
              Plugins and packages for voice-agent frameworks and automation tools. The Pipecat and LiveKit plugins are written and maintained by ReadAloud, are MIT licensed, and read your key from <code>READALOUD_API_KEY</code>. They can output 8&nbsp;kHz audio for phone calls, and interrupting the agent stops generation.
            </p>

            <h3 id="pipecat">Pipecat</h3>
            <p>Package <a href="https://pypi.org/project/pipecat-readaloud/" style={{ textDecoration: 'underline' }}><code>pipecat-readaloud</code></a> (<a href="https://github.com/tsushanth/pipecat-readaloud" style={{ textDecoration: 'underline' }}>source</a>). Requires <code>pipecat-ai</code> 1.12 or newer and Python 3.10+.</p>
            <pre style={{ overflowX: 'auto' }}><code>{`pip install pipecat-readaloud
export READALOUD_API_KEY=rtts_...`}</code></pre>
            <pre style={{ overflowX: 'auto' }}><code>{`import os
from pipecat_readaloud import ReadAloudHttpTTSService

tts = ReadAloudHttpTTSService(
    api_key=os.environ["READALOUD_API_KEY"],
    sample_rate=8000,   # 8000 for Twilio / Telnyx, 24000 native, 16000 also works
    settings=ReadAloudHttpTTSService.Settings(voice="readaloud-default", speed=1.0),
)
# then use it in your Pipeline: [..., llm, tts, transport.output(), ...]`}</code></pre>

            <h3 id="livekit">LiveKit Agents</h3>
            <p>Package <a href="https://pypi.org/project/livekit-plugins-readaloud/" style={{ textDecoration: 'underline' }}><code>livekit-plugins-readaloud</code></a> (<a href="https://github.com/tsushanth/livekit-plugins-readaloud" style={{ textDecoration: 'underline' }}>source</a>). Requires <code>livekit-agents</code> 1.8 or newer and Python 3.10+.</p>
            <pre style={{ overflowX: 'auto' }}><code>{`pip install livekit-plugins-readaloud
export READALOUD_API_KEY=rtts_...`}</code></pre>
            <pre style={{ overflowX: 'auto' }}><code>{`from livekit.agents import AgentSession
from livekit.plugins import readaloud

session = AgentSession(
    # stt=..., llm=...,
    tts=readaloud.TTS(voice="readaloud-default", sample_rate=24000),   # 24000 | 16000 | 8000
)`}</code></pre>

            <h3 id="vapi">Vapi</h3>
            <p>Vapi can call ReadAloud as a custom voice at <code>POST https://api.readaloudai.org/v1/vapi/custom-voice</code>. We have verified the endpoint directly: it returns raw 16-bit mono PCM (<code>application/octet-stream</code>) at 8000, 16000 and 24000 Hz and accepts your key as the <code>x-vapi-secret</code> header. On 2026-10-10 we also ran one real Vapi assistant call that used it as a custom voice with the inline secret: the call lasted 24 seconds, the assistant spoke five lines in the ReadAloud voice, and Vapi reported custom-voice latency of 266&nbsp;ms and 493&nbsp;ms on the two turns it measured. We have <b>not</b> tested the Custom Credential flow, the sample rate Vapi requested, how Vapi handles <code>429</code> responses and timeouts, or the audio quality by ear, so treat the Vapi setup as lightly tested.{integrationLink('vapi', 'Vapi integration')}</p>
            <pre style={{ overflowX: 'auto' }}><code>{`curl -f --show-error -X POST 'https://api.readaloudai.org/v1/vapi/custom-voice?voice=readaloud-default' \\
  -H "x-vapi-secret: $READALOUD_API_KEY" -H 'Content-Type: application/json' \\
  -d '{"message":{"type":"voice-request","text":"Hello from ReadAloud.","sampleRate":16000,"timestamp":1}}' \\
  -o out.pcm`}</code></pre>

            <h3 id="n8n">n8n</h3>
            <p>Community node <a href="https://www.npmjs.com/package/n8n-nodes-readaloud" style={{ textDecoration: 'underline' }}><code>n8n-nodes-readaloud</code></a> (<a href="https://github.com/tsushanth/n8n-nodes-readaloud" style={{ textDecoration: 'underline' }}>source</a>). It is a community node, not an n8n-verified one: version 0.1.2 is in n8n&rsquo;s verification review. In a self-hosted n8n, open Settings, Community Nodes, Install and enter the package name below, then add a ReadAloud API credential with your key. We installed it into a local n8n 2.42.6 and ran one workflow against the live API; n8n Cloud was not tested.{integrationLink('n8n', 'n8n integration')}</p>
            <pre style={{ overflowX: 'auto' }}><code>{`n8n-nodes-readaloud`}</code></pre>

            <h3 id="zapier">Zapier</h3>
            <p>ReadAloud is in the <a href="https://zapier.com/apps/readaloud/integrations" style={{ textDecoration: 'underline' }}>Zapier app directory</a> (<a href="https://github.com/tsushanth/zapier-readaloud" style={{ textDecoration: 'underline' }}>source</a>), currently in Zapier&rsquo;s beta period. It has one action, Convert Text to Speech, and no triggers. Add the action to a Zap, connect with your API key, and set the text. The step returns a link to an MP3, WAV or Opus file, along with the file name, voice, format, character count and size. Text is limited to 5,000 characters per step. Zapier reviewed and approved the app on 2026-10-14.</p>

            <h3 id="vercel-ai-sdk">Vercel AI SDK</h3>
            <p>Package <a href="https://www.npmjs.com/package/ai-sdk-provider-readaloud" style={{ textDecoration: 'underline' }}><code>ai-sdk-provider-readaloud</code></a> adds ReadAloud to <code>generateSpeech</code> in AI SDK 7. We ran it with <code>ai</code> 7.0.137 against the live API.{integrationLink('vercel-ai-sdk', 'Vercel AI SDK integration')}</p>
            <pre style={{ overflowX: 'auto' }}><code>{`npm install ai ai-sdk-provider-readaloud
export READALOUD_API_KEY=rtts_...`}</code></pre>
          </div>
        </section>

        <section className="ra-section" id="reference">
          <div className="ra-wrap">
            <h2>Reference</h2>
            <div className="ra-two" style={{ marginTop: 24 }}>
              <div className="ra-ref">
                <h3 style={{ marginTop: 0 }}>Authorize</h3>
                <p><code>POST https://api.readaloudai.org/tts/authorize</code> with JSON <code>{'{ "key", "engine" }'}</code>. <code>engine</code> is <code>&quot;live&quot;</code> (ReadAloud Live) or <code>&quot;studio&quot;</code> (ReadAloud Studio) and defaults to ReadAloud Studio. Returns <code>{'{ token, url }'}</code>. The token lasts 60 seconds, so authorize again for each new connection.</p>
                <ul>
                  <li><code>401</code> the key is invalid or revoked.</li>
                  <li><code>402</code> the free characters are used up. Add a payment method in your dashboard.</li>
                  <li><code>400</code> unknown engine.</li>
                </ul>

                <h3>Connect</h3>
                <p>Open <code>{'wss://…/tts?token=<token>'}</code> at the URL from authorize. Keep the connection open across requests. Audio is PCM16 little-endian, mono, 24 kHz.</p>

                <h3>Messages you send</h3>
                <ul>
                  <li><code>{'{ "type": "synthesize", "text": "…", "voice": "default", "speed": 1.0 }'}</code> speaks the text. ReadAloud Live accepts up to 5,000 characters per request.</li>
                  <li><code>{'{ "type": "stop" }'}</code> ends the current speech at once. Use it when the caller interrupts.</li>
                </ul>

                <h3>Messages you receive</h3>
                <ul>
                  <li><code>chunk_meta</code> a JSON frame, immediately followed by one binary audio frame, once per sentence. With the default ReadAloud Live setting below, the first sentence of a request may arrive as two chunks.</li>
                  <li><code>done</code> the request finished. <code>cancelled</code> you stopped it. Only finished requests are billed.</li>
                  <li><code>error</code> with a <code>message</code>. The connection stays usable unless it is closed.</li>
                </ul>

                <h3>Audio formats</h3>
                <p>Add <code>{'"format": "…"'}</code> to a synthesize message (ReadAloud Live engine). <code>pcm_24000</code> is the default. For phone lines use <code>mulaw_8000</code> or <code>alaw_8000</code> (G.711, 8 kHz); <code>pcm_8000</code> is also available. Each <code>chunk_meta</code> reports the <code>format</code> and <code>sample_rate</code> of the audio that follows. An unknown format returns an error and the connection stays open.</p>

                <h3>Faster first audio (ReadAloud Live)</h3>
                <p>ReadAloud Live cuts the first sentence at its first clause (comma, semicolon, colon or dash) and streams the first half sooner, so audio starts roughly 40&ndash;55% faster on longer first sentences. It is on by default. Add <code>{'"first_chunk_split": false'}</code> to a synthesize message or HTTP body to turn it off for that request. Only <code>true</code> and <code>false</code> are accepted, anything else is ignored. The SDKs expose this as <code>firstChunkSplit</code> (JavaScript) and <code>first_chunk_split</code> (Python).</p>

                <h3>HTTP streaming (ReadAloud Live)</h3>
                <p><code>POST</code> to the <code>http_url</code> returned by authorize with <code>Authorization: Bearer &lt;token&gt;</code> and JSON <code>{'{ "text", "voice", "speed", "format" }'}</code>. The response streams raw audio as each sentence is ready, with <code>X-Sample-Rate</code> and <code>X-Audio-Format</code> headers. At capacity you get <code>503</code> with <code>Retry-After</code>.</p>

                <h3>SDKs and MCP</h3>
                <p>The API is plain WebSocket and HTTP, so any client works; official client libraries are on PyPI and npm: <code>pip install readaloud</code> and <code>npm install readaloud</code>. Because a client takes your API key, use it from a server, not a browser. To use the voices from an AI assistant, see the <Link href="/developers/mcp" style={{ textDecoration: 'underline' }}>MCP server</Link>.</p>

                <h3>Capacity and errors</h3>
                <p>Each ReadAloud Live server handles up to 12 simultaneous streams, and a second server starts automatically under load. Beyond that you get <code>{'{ "type": "error", "message": "at capacity, retry shortly" }'}</code> and the socket closes with code <code>1013</code>. Retry with a short backoff.</p>

                <h3 id="cold-starts">Cold starts</h3>
                <p>The first request to a voice that has been idle is slower than the ones after it. ReadAloud Live voices typically start in 2 to 3 seconds. ReadAloud Studio voices run on GPUs that stop when idle, so the first request after a quiet period can take up to about a minute (a first request has been measured at about 44 seconds), and a little longer is possible. Later requests run at normal speed until the voice has been idle again for a few minutes.</p>
                <ul>
                  <li>Set a request timeout of at least 90 seconds for ReadAloud Studio, and retry once on a timeout or a <code>5xx</code> response.</li>
                  <li>To avoid the wait for a caller or a user, send a short warm-up request (a few characters, output discarded) with the same voice shortly before you need it, for example when a session starts.</li>
                  <li>Speech to text and instant voice cloning have their own cold-start notes in their sections below.</li>
                </ul>

                <h3 id="languages">Languages (beta)</h3>
                <p>ReadAloud Live has {RA_REGISTRY.phrase.liveVoicesTail}. ReadAloud Studio has {RA_VOICE_COUNTS.studio} {RA_REGISTRY.phrase.studioLanguages} voices. Every voice has a name, a language and a dialect, and is selected by its voice id: pass it as <code className="inl">voice</code> (OpenAI route) or in the path of <code className="inl">POST /v1/text-to-speech/&#123;voice_id&#125;</code>, and write the text in that language. <code className="inl">GET /v1/voices</code> lists them with <code>name</code>, <code>language</code>, <code>dialect</code> and <code>gender</code>.</p>
                <table className="ra-table">
                  <thead><tr><th>Language</th><th>Voices (name, dialect, voice id)</th></tr></thead>
                  <tbody>
                    {RA_LIVE_LANGUAGE_ROWS.map((r) => (
                      <tr key={r.language}><td>{r.label}</td><td>{r.details.map((v, i) => <span key={v.id}>{i > 0 ? '; ' : ''}{v.name}{v.dialect ? `, ${v.dialect}` : ''}, <code>{v.id}</code></span>)}{r.note ? ` ${r.note}` : ''}</td></tr>
                    ))}
                  </tbody>
                </table>
                <ul>
                  <li><b>Beta quality.</b> Spanish is a pilot and can sound weak on very short sentences. German and French read at a slow, audiobook pace. Portuguese starts with a short lead-in silence on some voices.</li>
                  <li><b>First use.</b> ReadAloud Live voices typically start in 2 to 3 seconds on the first request. ReadAloud Studio voices that have been idle can take up to about a minute. After that both run at normal speed; see <a href="#cold-starts" style={{ textDecoration: 'underline' }}>Cold starts</a>.</li>
                  <li><b>Model ids.</b> <code>eleven_flash_v2_5</code> and <code>eleven_turbo_v2_5</code> still list English only; a language voice is selected by its voice id.</li>
                  <li><b>Attribution.</b> The German, French, Spanish, Italian and Portuguese voices are trained on openly licensed (CC BY 4.0) data. If you publish audio, credit the dataset authors listed on the <a href="/credits" style={{ textDecoration: 'underline' }}>credits page</a>.</li>
                </ul>

                <h3 id="voice-cloning">Voice cloning</h3>
                {STUDIO ? (<>
                <p>Two ways to clone. <b>Trained voice:</b> upload your own recordings and use the result with <code className="inl">custom:&lt;id&gt;</code>; training runs automatically on GPU and takes about 30–60 minutes. <b>Instant clone:</b> from a short recording plus a spoken consent phrase, ready immediately; see <a href="#voice-cloning-api" style={{ textDecoration: 'underline' }}>instant voice cloning</a> below. Only clone your own voice, or one you have the speaker&rsquo;s recorded consent for.</p>
                <VoiceCloningDocs />
                </>) : (
                <p>{UNAVAILABLE_COPY.customVoiceStudio} <b>Instant clone</b> works today: a short recording plus a spoken consent phrase, ready immediately; see <a href="#voice-cloning-api" style={{ textDecoration: 'underline' }}>instant voice cloning</a> below. Only clone your own voice, or one you have the speaker&rsquo;s recorded consent for.</p>
                )}

                <h3 id="voice-cloning-api">Instant voice cloning with consent (your own voice only)</h3>
                {CLONE_EL ? <p>Coming from ElevenLabs? The same cloning is also available at the ElevenLabs path <code className="inl">POST https://api.readaloudai.org/v1/voices/add</code>, so <code className="inl">voices.ivc.create</code> in the official SDKs works with a consent step added; see <Link href="/developers/migrate-from-elevenlabs#voice-cloning" style={{ textDecoration: 'underline' }}>Migrate from ElevenLabs</Link>.</p> : <p>Coming from ElevenLabs? Cloning at the ElevenLabs path (<code className="inl">voices.ivc.create</code> in the official SDKs, with a consent step added) is coming soon; see <Link href="/developers/migrate-from-elevenlabs#voice-cloning" style={{ textDecoration: 'underline' }}>Migrate from ElevenLabs</Link>.</p>}
                <ConsentVoiceCloningDocs />

                <h3 id="speech-to-text">Speech to text (batch)</h3>
                <p>Transcribe a finished recording with ReadAloud speech to text. Try it in the browser at <Link href="/transcribe" style={{ textDecoration: 'underline' }}>/transcribe</Link>, or with an API key through the MCP tool <code>speech_to_text</code> (up to 25&nbsp;MB per call). The routes below are batch: you upload a file and get the whole transcript back. Live transcription is early: a WebSocket at <code>wss://api.readaloudai.org/v1/speech-to-text/realtime</code> in the ElevenLabs Scribe Live shape works for English, Spanish and German (details and limits on <Link href="/developers/migrate-from-elevenlabs" style={{ textDecoration: 'underline' }}>Migrate from ElevenLabs</Link>). There is no entity detection. Speaker labels are available with <code>diarize=true</code> (below).</p>
                <p><b>1. Authorize.</b> <code>POST https://api.readaloudai.org/stt/authorize</code> with JSON <code>{'{ "key" }'}</code>. Returns <code>{'{ token, url }'}</code>. It uses the same key, the same <code>401</code> and <code>402</code> errors, and the same 60 second token as the voice API. Authorize again if the token has expired before you upload. It returns <code>501</code> if speech to text is not enabled.</p>
                <p><b>2. Upload.</b> <code>POST &lt;url&gt;/v1/stt</code> with <code>Authorization: Bearer &lt;token&gt;</code> and the audio as the raw request body, or as a <code>multipart/form-data</code> upload in a <code>file</code> field. Parameters go in the query string (or as form fields):</p>
                <ul>
                  <li><code>format</code> <code>auto</code> (default, detected from the file), <code>wav</code>, <code>flac</code>, <code>mp3</code>, <code>ogg</code> or <code>m4a</code>. For headerless phone audio use <code>mulaw_8000</code> or <code>alaw_8000</code> (G.711, 8 kHz mono) or <code>pcm_16000</code> (16-bit little-endian, 16 kHz mono).</li>
                  <li><code>language</code> <code>auto</code> (default) lets speech to text detect the language. Or pass a two-letter code such as <code>en</code>. Many languages are supported. On clean read speech (FLEURS, 100 sentences per language, word error rate without number normalisation) we measured: Italian 2%, Spanish 4%, Portuguese 5%, French 5%, English 5.5%, Polish 6%, German 6%, Indonesian 6%, Turkish 6%, Dutch 7%, Russian 7% and Ukrainian 7%; Japanese 5% and Chinese 8% (character error); Vietnamese about 11%, Korean 13% and Arabic 18% (lower accuracy). Hindi is about 30% and works best with <code>language=hi</code> set, because auto-detect labels some Hindi as Urdu. We do not claim Bengali. Auto-detection was correct on 100% of these clips (98% for Ukrainian). Accuracy on telephone audio, noise, accents and very short utterances will be lower. We measured English telephone audio and noise (see <a href="#stt-how-we-measured" style={{ textDecoration: 'underline' }}>What we measured</a>) but not telephone audio, noise or accents in other languages. In a separate check on eight languages, 0 of 240 clips of one second or longer came back empty, but 68 of 240 clips shorter than one second did (28%; mostly one-word cut-outs, where dropping the text is often right because the alternative is invented subtitle credits).{/* source: research/W44/REPORT.md, short clips and non-speech sections */}</li>
                  <li><code>word_timestamps</code> <code>true</code> (default) or <code>false</code>.</li>
                  <li><code>diarize</code> <code>false</code> (default) or <code>true</code> to label who is speaking. Each word gets an integer <code>speaker</code> (0, 1, 2&hellip;, numbered in the order they first speak) and the response gains a <code>speakers</code> block: <code>{'{ count, utterances: [{ speaker, start, end, text, first_word, last_word }], warnings }'}</code>. The transcript text and word times are unchanged. Up to 8 speakers and 1 hour of audio per request. Not billed any differently.</li>
                  <li><code>max_speakers</code> (with <code>diarize=true</code>) an integer from 1 to 8. If you know how many people are talking, set it: the smallest detected speakers are folded into the nearest remaining one until at most that many are left. <code>speakers.warnings</code> then includes <code>speakers_merged</code> and <code>speakers.merged_speakers</code> says how many were folded in. A real extra speaker is lost by definition, so leave it unset when you do not know.</li>
                  <li><code>keyterm</code> (repeat it, one per term) names, products or jargon to get right. Up to 500 terms; about the 60 most relevant are used to bias recognition on each request and every term is checked afterwards, so longer lists work but help less.</li>
                  <li><code>dict_mode</code> <code>off</code> (default) or <code>shortlist</code> for dictionaries over 500 terms, up to 3,000. We transcribe once without the dictionary, choose the terms that sound like words actually spoken, and use only those. Send big lists as one <code>keyterms_json</code> value instead of thousands of <code>keyterm</code> parameters. English dictionaries only: for other languages the dictionary is ignored. Not available with <code>guard=off</code>.</li>
                  <li><code>keyterms_json</code> (with <code>dict_mode=shortlist</code>) a JSON array of strings or <code>{'{ "term", "tier": 1|2|3, "alternatives": [...] }'}</code>. Tier 1 terms win ties and keep their near-sound-alikes out of the prompt; tier 3 terms are only used to correct the transcript afterwards. Mark confusable names with a lower tier or list them as alternatives.</li>
                </ul>
                <p>The response is JSON: <code>{'{ text, language, language_probability, duration, words: [{ word, start, end }], segments: [{ id, start, end, text }] }'}</code>, with times in seconds. Long uploads may be answered with a <code>303</code> redirect while we work; your HTTP client has to follow it (<code>curl -L</code>; most libraries do).</p>
                <p><b>How accurate are speaker labels?</b> On 78 real two-party phone calls (about 3 hours, English, caller and callee on separate recorded channels), 99.0% of words were attributed to the correct side of the call, and the label never collapsed two people into one. The speaker <em>count</em> is less reliable: it was exactly 2 on 67% of those calls, and the rest were split into 3 or 4 speakers. If you know a call has two parties, treat extra speakers as splits of the two main ones, or set <code>max_speakers=2</code>, or record each side on its own channel and skip diarization. Accuracy drops with many speakers (above about 6), very short turns, overlapping speech and narrowband audio; <code>warnings</code> lists <code>many_speakers</code>, <code>speaker_cap_reached</code> (8), <code>short_turns</code> and <code>telephony_audio</code> when they apply. We have not measured meetings with many speakers or languages other than English. The first diarize request after a quiet period adds a few seconds while the model loads.</p>
                <p><b>How well do long dictionaries work?</b> On a deliberately hard synthetic test (600 spoken sentences full of look-alike names, English, most dictionary terms never spoken), the share of spoken terms found was 71% with 100 terms, 68% with 300, 66% with 1,000 and 64% with 3,000, against 45% with no dictionary. A long list does not perform like a short one. Marking your important terms as tier 1 raised their hit rate from 67% to 75% at 1,000 terms, at the cost of their look-alikes. We have not measured real contact lists or languages other than English.{/* source: research/W50/results/summary.json */}</p>
                <p><b>How many terms should I send?</b> Send the terms you actually expect in that recording, ideally 100 or fewer, and put the most important ones first (or mark them tier 1). More terms are not better: recognition of the right term drifts down as the list grows, as above. Terms that sound alike (Sushant and Sushma, Kubernetes and Kubeflow) cost accuracy, because when both are on the list and the audio fits either one we cannot tell which you meant. On short, easy lists the gain can be large and the risk is small: with 15 distinctive names and jargon terms, one speaker, 101 quiet clips, the share of those terms transcribed correctly went from 63% to 100% (19 occurrences, so treat it as an example, not a rate). On our mixed phone and noise test set a 40-term list barely moved term accuracy (87.5% to 89.6% of 48 occurrences), word error rate was unchanged overall (13.8% to 13.7%) and slightly worse on the real-phone clips (9.8% to 10.4%), so test a dictionary on your own audio before relying on it. In the long-dictionary test above, requests with a dictionary took roughly 0.7 to 1.2 seconds longer at the median than without one.{/* source: research/W31/REPORT.md (owner clips); research/W32/data/results_w32gpu.md (test-split term hit, 48 occurrences, WER with 40 terms); research/W23/REPORT.md (confusables); research/W50/results/summary.json (client_ms_p50 979 ms unprompted vs 1,650-2,260 ms with dictionaries) */}</p>
                <pre style={{ overflowX: 'auto' }}><code>{`TOKEN=$(curl -s https://api.readaloudai.org/stt/authorize \\
  -H 'content-type: application/json' -d '{"key":"rtts_..."}' | jq -r .token)
# the response also has "url": use it in place of <url> below
curl -L -X POST "<url>/v1/stt?language=auto" \\
  -H "Authorization: Bearer $TOKEN" --data-binary @call.wav`}</code></pre>
                <ul>
                  <li><code>400</code> unsupported or undecodable audio, an unknown <code>format</code> or <code>language</code>, or an empty body.</li>
                  <li><code>401</code> the token is missing, invalid or expired.</li>
                  <li><code>413</code> over the limits: 200 MB per upload and 3 hours of audio (1 hour with <code>diarize=true</code>).</li>
                  <li><code>502</code> speaker labelling failed with <code>diarize=true</code>. Retry, or retry without <code>diarize</code>. Not billed.</li>
                  <li><code>504</code> the request took longer than 15 minutes in total. Split the file and retry.</li>
                </ul>
                <p><b>Price:</b> $0.11 per hour of audio, billed by the second on the audio&rsquo;s full length (silence included) once the transcript is returned, with a 10 second minimum per request (so a 3 second clip is billed as 10 seconds, $0.0003). The minimum is billing only: the transcript and the returned duration are unchanged. Failed requests, and requests with no audio, are not billed. ElevenLabs lists Scribe v3 batch at {formatUsd(ELEVENLABS_PRICES.stt.batch.perHourUsd)} per hour and Scribe v3 Live (realtime) at {formatUsd(ELEVENLABS_PRICES.stt.realtime.perHourUsd)} per hour (its API pricing page, read {ELEVENLABS_PRICES.retrievedOn}), so ReadAloud batch is about {Math.round((1 - READALOUD_PRICES.sttBatchPerHourUsd / ELEVENLABS_PRICES.stt.batch.perHourUsd) * 100)}% lower; ReadAloud&rsquo;s realtime speech to text is early and has no published price yet. The batch route uses the same free allowance as the voice API: 10,000 free characters is about 54 minutes of audio. On your invoice it appears as character equivalents on the same meter (about 3 per second of audio).</p>
                <p id="stt-how-we-measured"><b>What we measured.</b> All of these are English, on test sets we assembled, with no vendor comparison. They are not a guarantee for your audio: record a few of your own calls and score them before you commit.{/* source: research/W32/data/results_w32gpu.md (live guard, held-out W31 test split, no dictionary unless stated); research/W31/REPORT.md (noise-only probes); research/W44/REPORT.md; LibriTTS-R run in the 2026-10 STT launch notes */}</p>
                <ul>
                  <li><b>Real narrowband phone-style audio.</b> 296 clips of role-played customer calls recorded as real 8 kHz telephone-bandwidth audio. Word error rate 9.8% (10.4% with a 40-term dictionary), and 90.2% of spoken digit sequences were exactly right (89.7% with the dictionary). Scoring ignores filler words and number formatting. The files are stored at 16 kHz and we do not know the original phone codec, the calls are role-played rather than live customer calls, and this is a single test set.</li>
                  <li><b>Noise is our weaker case.</b> With background noise mixed in at 10 dB (578 clips, noise recordings from a public sound library mixed in by us) the word error rate was 17.8% and digit sequences were 84.6% right (17.0% and 86.2% with a dictionary). The same test set mixes clean, simulated-telephone, real-telephone and noisy clips; over all 1,156 items the word error rate was 13.8%.</li>
                  <li><b>Clean read speech.</b> On 100 short clips of read English speech (a public read-speech test set, about 9 minutes, roughly 1,500 words) word error rate was 2.6% on clean audio and 2.8% on the same clips simulated as 8 kHz telephone audio. That is studio-quality read speech with no background noise or real codec damage, so it is the best case, not what to expect on calls.</li>
                  <li><b>Known failure modes.</b> In the test set above 0.3% of clips (4 of 1,156) came back with no text at all. On recordings with no speech, text was invented on about 6% of 184 English noise, music and call-line-gap clips (2026-10-05; a later change to the filter did not alter this within noise), and on 3 to 11% of non-speech clips across the language check. Check the output when the audio may be silent.</li>
                </ul>
                <p>We have not measured live customer calls, accents, far-field microphones or real background noise, and we measured other languages only on clean read speech (see the language list above). The first request after a quiet period can take about ten extra seconds while a GPU starts.</p>
                <p><b>Cold starts and timeouts.</b> The first request after a quiet period can take 10 to 18 seconds while the GPU starts. Use a request timeout of at least 60 seconds, and retry once on a timeout or a 5xx response. After that, a short clip takes about a second. The web transcribe page pre-warms the worker when you open it; pre-warming for MCP sessions is planned but not live yet, so MCP clients should apply the same timeout and one retry.</p>

                <h3 id="dubbing">Dubbing</h3>
                <p>
                  Upload a recording in one language and get back a version spoken in another,
                  with each translated segment timed to roughly match the original. Pipeline:
                  transcribe &rarr; translate segment-by-segment &rarr;
                  resynthesize each segment, speeding up or slowing down (0.5&times;&ndash;2&times;)
                  so it fits the original segment&rsquo;s timing. Try it in the browser at{' '}
                  <Link href="/dub" style={{ textDecoration: 'underline' }}>/dub</Link>.
                </p>
                {ONE_KEY ? (
                <p><b>Credentials.</b> One key works everywhere. The REST endpoints below (dubbing, voice
                  conversion, {DESIGN ? 'voice design, ' : ''}audio isolation and audiobooks) accept your <code>rtts_</code> key
                  directly, the same key you use for text to speech and speech to text. Send it as{' '}
                  <code>Authorization: Bearer rtts_...</code> or as the <code>xi-api-key</code> header
                  (the header name ElevenLabs SDKs and scripts already use). They also still accept a
                  signed-in <b>session token</b> (<code>Authorization: Bearer &lt;session token&gt;</code>),
                  and the <Link href="/developers/mcp" style={{ textDecoration: 'underline' }}>MCP server</Link> tools
                  work with the same key (<code>dub_audio</code>, <code>convert_voice</code>,{' '}
                  {DESIGN && <><code>design_voice</code>, </>}the audiobook tools). The work is billed to the account the key
                  belongs to. Keys you create in the console above belong to your account; a key that is not
                  tied to an account gets <code>403</code>, and a revoked or unknown key gets <code>401</code>.
                  A key whose account has used up its free credits and has no payment method gets <code>402</code>.
                  Free credits are per account, so they follow the account, not the key. Requests are rate limited
                  per account; a <code>429</code> carries a <code>Retry-After</code> header. Creating and revoking
                  keys stays in the console and needs a session token, never a key. Instant voice cloning is at{' '}
                  <code>https://readaloudai.org/api/v1/voice-clones</code>.
                </p>
                ) : (
                <p><b>Credentials.</b> The REST endpoints below (dubbing, voice
                  conversion, {DESIGN ? 'voice design, ' : ''}audio isolation and audiobooks) accept either a signed-in{' '}
                  <b>session token</b> (<code>Authorization: Bearer &lt;session token&gt;</code>) or an
                  API key that our own <Link href="/developers/mcp" style={{ textDecoration: 'underline' }}>MCP server</Link>{' '}
                  passes on for you. They do <b>not</b> accept your <code>rtts_</code> key
                  directly yet: using it straight on these paths is coming soon. To
                  use an API key today, call the matching MCP tool (<code>dub_audio</code>,{' '}
                  <code>convert_voice</code>, {DESIGN && <><code>design_voice</code>, </>}the audiobook tools).
                  Through MCP, the work is billed to the account the key belongs to. Keys you create
                  in the console above belong to your account; a key that is not tied to an account
                  gets <code>402</code> from dubbing{DESIGN ? ', voice design' : ''} and voice conversion. Free credits are per account, so they follow the account, not the key.
                  Speech to text and voice cloning have their own key-based routes, described in their
                  sections (instant voice cloning is at <code>https://readaloudai.org/api/v1/voice-clones</code>).
                </p>
                )}
                <p><b>1. Submit.</b> <code>POST https://api.readaloudai.org/api/dub</code>,
                  {ONE_KEY ? <><code>Authorization: Bearer &lt;your key&gt;</code> (or <code>xi-api-key</code>, or a session token; the MCP tool <code>dub_audio</code> takes clips up to 25&nbsp;MB),</> : <><code>Authorization: Bearer &lt;your session token&gt;</code> (or use the MCP tool <code>dub_audio</code> with an API key; the tool takes clips up to 25&nbsp;MB),</>}
                  <code>multipart/form-data</code> with an <code>audio</code> file (wav, flac, ogg,
                  mp3, mp4, m4a or webm, up to 50&nbsp;MB) and body fields <code>target_language</code>{' '}
                  (required), <code>source_language</code> (optional, auto-detected otherwise) and{' '}
                  <code>voice_id</code> (optional). Returns <code>202</code> with{' '}
                  <code>{'{ job_id, status: "processing" }'}</code>.
                </p>
                <p><b>2. Poll.</b> <code>GET /api/dub/:job_id</code> returns{' '}
                  <code>{'{ status, audio_url, segments: [{ source_text, translated_text, start_sec, end_sec, speed_used }], error }'}</code>{' '}
                  once <code>status</code> is <code>ready</code> or <code>failed</code>. The result is a
                  single WAV file. The MCP equivalent is <code>get_dub_status</code>.
                </p>
                <ul>
                  <li><code>400</code> missing/oversized/unsupported audio, or a missing <code>target_language</code>.</li>
                  <li><code>402</code> your free credits are used up. Add a payment method.</li>
                  <li><code>404</code> unknown job, or a job that belongs to someone else.</li>
                </ul>
                <p><b>Price:</b> $0.15 per minute of source audio, billed by the second rounded up, with a 30 second minimum ($0.075), once the job completes. Failed jobs are not billed. On your invoice it appears as character equivalents on the same meter as text-to-speech (250 per second of audio; 15,000 per minute).</p>
                <p><b>Known limitations.</b> Audio only &mdash; no video muxing or subtitle burn-in. Segment timing is a v1 approximation (whole-segment speed scaling, not real phoneme-level alignment), so lip-sync-grade timing shouldn&rsquo;t be expected. Jobs run in-memory on a single instance rather than a durable queue, so a deploy or restart while a job is in flight will lose it &mdash; resubmit if that happens. Each segment over 2,000 characters is truncated.</p>

                <h3 id="sound-effects">Sound effects</h3>
                <p>Sound effect generation is temporarily unavailable while we rework its cost. It will return here when it is ready.</p>

                <h3 id="voice-convert">{DESIGN ? <>Voice conversion &amp; voice design</> : 'Voice conversion'}</h3>
                <p>
                  <b>Voice conversion</b> spins up your own on-demand GPU container so your
                  audio never sits on a shared server, and re-sings/re-speaks a source
                  recording in a target voice. Try it in the browser at{' '}
                  <Link href="/convert-voice" style={{ textDecoration: 'underline' }}>/convert-voice</Link>. It accepts a session
                  token, or an API key through the MCP tool <code>convert_voice</code> (see Credentials
                  under dubbing above), which sets up your private converter on the first call (about 3
                  minutes, and it returns a temporary error until it is ready, so call it again).
                </p>
                {DESIGN ? (
                <p><b>Voice design.</b> <code>POST /api/voice-design</code> generates a synthetic voice from a
                  text description and a sample sentence ({ONE_KEY ? <>your <code>rtts_</code> key or a session token, or</> : <>session token, or</>} the MCP tools{' '}
                  <code>design_voice</code> and <code>get_voice_design</code>). Try it at{' '}
                  <Link href="/design-voice" style={{ textDecoration: 'underline' }}>/design-voice</Link>. It uses your free
                  credits, then needs a payment method.
                </p>
                ) : (
                <p><b>Voice design.</b> {UNAVAILABLE_COPY.voiceDesign}</p>
                )}
                <p><b>1. Deploy your container.</b> <code>POST /api/voice-convert/deploy</code> ({ONE_KEY ? 'same key or session-token auth' : 'same session-token auth'}).
                  Check status with <code>GET .../deploy</code>, tear down with <code>DELETE .../deploy</code> when you&rsquo;re done
                  &mdash; you aren&rsquo;t billed for idle deploy time, only completed jobs (see pricing below).
                </p>
                <p><b>2. Submit a job.</b> <code>POST /api/voice-convert/conversions</code> (multipart{' '}
                  <code>source</code> + <code>target</code> files) &mdash; wav, flac, ogg, mp3, mp4 or m4a, up to
                  25&nbsp;MB. It requires an exact <code>consent_statement</code> field confirming you have rights to the audio.
                </p>
                <p><b>3. Poll and fetch.</b> <code>GET .../conversions/:id</code> for status, then{' '}
                  <code>GET .../:id/audio</code> for the result (raw WAV bytes).
                </p>
                <ul>
                  <li><code>400</code> no deployment, missing/bad file, or missing/wrong <code>consent_statement</code>.</li>
                  <li><code>400</code> with <code>code: "deployment_required"</code>: no converter yet. <code>POST /api/voice-convert/deploy</code>, poll <code>GET</code> until <code>status: "ready"</code> (about 3 minutes), then retry.</li>
                  <li><code>401</code> not signed in. <code>402</code> your free credits are used up. Add a payment method.</li>
                  <li><code>409</code> a deployment already exists. <code>429</code> over 10 requests/hour.</li>
                  <li><code>503</code> the GPU backend isn&rsquo;t configured in this environment.</li>
                </ul>
                <p><b>Price:</b> voice conversion is $0.10 per minute of source audio, with a 45 second minimum ($0.075). It is billed by the second rounded up, only for completed jobs. On your invoice it appears as character equivalents on the same meter as text-to-speech (10,000 per minute).{DESIGN ? ' Voice design is billed per generated voice on its own meter.' : ''}</p>

                <h3 id="audiobooks">Audiobooks</h3>
                <p>
                  Turn a block of text or an EPUB into a chaptered audiobook: each chapter is
                  synthesized as its own long-form job, then all chapters can be exported as one
                  MP3 with embedded chapter markers. Try it in the browser at{' '}
                  <Link href="/audiobooks" style={{ textDecoration: 'underline' }}>/audiobooks</Link>. Accepts {ONE_KEY ? <>your <code>rtts_</code> key or a session token, and the
                  same key</> : <>a session token, or an API key</>} through the MCP tools <code>create_audiobook</code>,{' '}
                  <code>get_audiobook_status</code> and <code>export_audiobook</code>.
                </p>
                <p><b>1. Create.</b> <code>POST /api/audiobooks</code> with{' '}
                  <code>{'{ title, voice_id, speed?, source_type: "text" | "epub", text? | epub_base64? }'}</code>.
                  Chapters are detected automatically and queued as individual TTS jobs.
                </p>
                <p><b>2. Poll.</b> <code>GET /api/audiobooks/:id/status</code> for per-chapter status
                  and duration.
                </p>
                <p><b>3. Export.</b> Once every chapter is <code>ready</code>,{' '}
                  <code>POST /api/audiobooks/:id/export</code> concatenates them into one MP3 with ID3
                  chapter markers and returns a signed download URL.
                </p>
                <ul>
                  <li><code>400</code> a chapter isn&rsquo;t ready yet, no chapters detected, or a chapter over
                    your plan&rsquo;s per-job character limit.</li>
                  <li><code>404</code> unknown audiobook, or one that belongs to someone else.</li>
                </ul>
                <p><b>Price:</b> billed the same way as regular long-form text-to-speech &mdash; per
                  character on the standard meter, once per chapter. There is no separate
                  audiobook charge.</p>
                <p><b>Known limitation.</b> The export step is newly enabled and has been reviewed
                  but not yet exercised against a real multi-chapter book end-to-end in production
                  &mdash; if a chapter-marker or concatenation edge case turns up, <Link href="mailto:support@readaloudai.org" style={{ textDecoration: 'underline' }}>let us know</Link>.</p>

                <h3>Pricing and benchmarks</h3>
                <p>ReadAloud Live $0.004 and ReadAloud Studio $0.01 per 1,000 characters; speech to text $0.11 per hour of audio; dubbing $0.15 per audio minute and voice conversion $0.10 per audio minute, each billed by the second rounded up (with the minimums above); audiobooks bill per character like regular text-to-speech. Cloning a voice through the API costs $2.50 per voice when you commit the dataset. Audio-based usage appears on your invoice as character equivalents on the text-to-speech meter ($0.01 per 1,000). See <Link href="/#engines" style={{ textDecoration: 'underline' }}>engines and benchmarks</Link> for how we measured latency against ElevenLabs.</p>
                <h4 id="vs-elevenlabs">ReadAloud and ElevenLabs: prices read {ELEVENLABS_PRICES.retrievedOn}, latency measured 2026-10-10</h4>
                <p>Prices are ElevenLabs&rsquo; published pay-as-you-go API list prices for text to speech, read from its pricing page on {ELEVENLABS_PRICES.retrievedOn} (unchanged from our 2026-10-10 reading). Time to first audio is the median (p50) and 95th percentile (p95) in milliseconds, measured in San Jose with short call-centre sentences.</p>
                <div className="ra-table-wrap" style={{ marginTop: 8 }}>
                  <table className="ra-table">
                    <thead><tr><th>Service</th><th>Per 1,000 characters</th><th>Per 1M characters</th><th>Warm connection, p50 / p95</th><th>New connection, p50 / p95</th></tr></thead>
                    <tbody>
                      <tr><td>ReadAloud, default voice (<code>readaloud-default</code>)</td><td>$0.004</td><td>$4</td><td>about 250 / 340-360 ms</td><td>about 290 / 370-440 ms</td></tr>
                      <tr><td>ElevenLabs Flash v2.5</td><td>$0.04</td><td>$40</td><td>166-174 / 190-220 ms</td><td>200-280 / 410-490 ms</td></tr>
                      <tr><td>ElevenLabs v4 Turbo</td><td>$0.04 list</td><td>$40 list</td><td>187-196 / 290-460 ms</td><td>about 222 / 250-370 ms</td></tr>
                      <tr><td>ElevenLabs v2 Multilingual</td><td>$0.08</td><td>$80</td><td>about 1,040 / 1,140 ms</td><td>about 1,090 / 1,220 ms</td></tr>
                      <tr><td>ElevenLabs v3</td><td>$0.08</td><td>$80</td><td colSpan={2}>not measured</td></tr>
                      <tr><td>ElevenLabs v3 Conversational</td><td>$0.04</td><td>$40</td><td colSpan={2}>not measured</td></tr>
                      <tr><td>ElevenLabs v4</td><td>$0.08 list</td><td>$80 list</td><td colSpan={2}>not measured</td></tr>
                    </tbody>
                  </table>
                </div>
                <ul>
                  <li><b>Price:</b> at list prices ReadAloud is one tenth of ElevenLabs Flash and v4 Turbo ($4 against $40 per million characters) and one twentieth of v2 Multilingual, v3 and v4 ($4 against $80). ElevenLabs runs time-limited promotions that lower some of these prices; the figures here are list prices. ElevenLabs conversational agents list at $0.08 per call minute with the language model billed separately; ReadAloud bills text to speech by character only.</li>
                  <li><b>Speed:</b> ElevenLabs Flash was faster than ReadAloud in our runs, by roughly 80 ms at the median on a warm connection. We do not claim ReadAloud is faster than Flash. It was about four times faster than v2 Multilingual, the model most often chosen for quality.</li>
                  <li><b>Quality:</b> we do not claim the same voice quality as ElevenLabs, which has far more voices and languages. ReadAloud Live has {RA_REGISTRY.phrase.liveVoicesTail}; ReadAloud Studio has {RA_VOICE_COUNTS.studio} {RA_REGISTRY.phrase.studioLanguages} voices. We do not publish side-by-side audio; try the default voice on your own text.</li>
                  <li><b>Capacity:</b> each server accepts a limited number of simultaneous streams and more servers start under load. Past capacity you get the <code>at capacity</code> error described above; retry with backoff.</li>
                </ul>
                <p className="ra-small">Method: two runs on 2026-10-10, 08:11 to 08:16 UTC (about 1 a.m. in San Jose, a quiet hour), from a throwaway machine in the Fly.io San Jose region, requests interleaved between services. Each run had 40 requests per service on a reused connection and 20 on a new connection, rotating through six sentences of 35 to 60 characters. Time is from sending the request to the first audio byte. ReadAloud was reached the way a customer reaches it: authorize (about 15 ms), then a direct WebSocket; the new-connection figure includes the connection handshake but not the authorize call. ElevenLabs was reached over its streaming HTTP API, <code>pcm_24000</code> output, default settings, with our own account; its new-connection figure includes TCP and TLS setup. v2 Multilingual was measured in one run only. With 20 to 40 samples the 95th percentile is rough, and results change with the hour, the sentence and the connection. Prices exclude taxes and ElevenLabs plan allowances. Re-check ElevenLabs&rsquo; pricing page before you rely on these figures; ElevenLabs advertises lower model latency than the end-to-end figures here, which include the network.</p>
              </div>
              <div><CodeTabs /></div>
            </div>
          </div>
        </section>
      </main>
      <RaFooter />
    </div>
  )
}
