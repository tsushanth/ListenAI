import RaHeader from '@/components/ra/RaHeader'
import RaFooter from '@/components/ra/RaFooter'
import DevSurveyForm from '@/components/ra/DevSurveyForm'

// Reached only from the follow-up email (single-use link). Not indexed.
export const metadata = {
  title: 'Developer survey - ReadAloud AI',
  description: 'A one-minute survey for ReadAloud API key holders.',
  robots: { index: false, follow: false },
}

export default function DevSurveyPage() {
  return (
    <div className="ra">
      <RaHeader />
      <main>
        <section className="ra-section" style={{ paddingTop: 48 }}>
          <div className="ra-wrap ra-narrow" style={{ maxWidth: 640 }}>
            <h1 style={{ fontSize: 'clamp(1.8rem, 5vw, 2.6rem)', marginBottom: 16 }}>1-minute developer survey</h1>
            <DevSurveyForm />
          </div>
        </section>
      </main>
      <RaFooter />
    </div>
  )
}
