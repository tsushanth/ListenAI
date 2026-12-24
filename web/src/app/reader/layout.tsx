// /reader is a client page and cannot export metadata; its canonical lives here.
export const metadata = { alternates: { canonical: 'https://readaloudai.org/reader' } }

export default function ReaderLayout({ children }: { children: React.ReactNode }) {
  return children
}
