import type { AiSummary } from '../api/summary'
import { Icon } from '../ui/icons'
import { RichText } from '../ui/RichText'

// The AI summary result, laid out as V6's AI Summary page: a header (AI Summary, what it is, the confidence), Document
// Summary, and Key Facts Extracted with a tick on each fact. V6's other cards (compliance, recommendations, trend
// insight) are switched off there and are not shown here.

export function SummaryCard({ title, data }: { title: string; data: AiSummary }) {
  return (
    <article className="aisum" aria-label={`AI Summary: ${title}`}>
      <header className="aisum-head">
        <span className="aisum-bot">
          <Icon name="spark" size={18} />
        </span>
        <div className="aisum-title">
          <h3>AI Summary</h3>
          <p className="ellipsis" title={title}>
            {data.summary ? title : 'No summary content returned'}
          </p>
        </div>
        {data.confidence !== null && (
          <div className="aisum-conf" aria-label={`Confidence ${data.confidence}%`}>
            <span>Confidence</span>
            <b>{data.confidence}%</b>
          </div>
        )}
      </header>

      <section className="aisum-card">
        <h4>
          <Icon name="spark" size={16} />
          Document Summary
        </h4>
        {data.summary ? <p className="aisum-text"><RichText text={data.summary} /></p> : <p className="aisum-none">No document summary available.</p>}
      </section>

      <section className="aisum-card">
        <h4>
          <Icon name="flow" size={16} />
          Key Facts Extracted
        </h4>
        {data.facts.length > 0 ? (
          <ul className="aisum-facts">
            {data.facts.map((fact, i) => (
              <li key={`${fact.label}-${i}`}>
                <span className="aisum-tick" aria-hidden="true">
                  <Icon name="check" size={14} stroke={2.6} />
                </span>
                <RichText text={fact.value} />
              </li>
            ))}
          </ul>
        ) : (
          <p className="aisum-none">No key facts extracted.</p>
        )}
      </section>
    </article>
  )
}
