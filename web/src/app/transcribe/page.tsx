import ToolPageShell from '@/components/ra/ToolPageShell'
import Transcriber from '@/components/ra/Transcriber'

export const metadata = {
  title: 'Transcribe audio - ReadAloud AI',
  description: 'Turn recordings into text with word timestamps. Download TXT, SRT or VTT.',
  alternates: { canonical: 'https://readaloudai.org/transcribe' },
}

export default function TranscribePage() {
  return (
    <ToolPageShell
      eyebrow="Voice API · Speech to text"
      title="Turn a recording into a transcript"
      lede="Upload audio, get the text with word timestamps. Copy it or download it as TXT, SRT or VTT. Speaker labels and custom vocabulary are available through the API, not on this page."
    >
      <Transcriber />
    </ToolPageShell>
  )
}
