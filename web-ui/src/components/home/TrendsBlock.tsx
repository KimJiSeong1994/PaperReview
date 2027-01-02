import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { arxivUrl, dayLabel, fetchTrends, isStale, type Trends } from '../../api/trends';
import './Trends.css';

/** Three papers and the way to the full page. Takes no room without a recent list. */
export default function TrendsBlock() {
  const [trends, setTrends] = useState<Trends>();
  useEffect(() => {
    const controller = new AbortController();
    fetchTrends(controller.signal, true).then(data => {
      if (!controller.signal.aborted && data.generated_at && !isStale(data.generated_at, Date.now())) setTrends(data);
    })
      .catch(() => { /* The home works without it. */ });
    return () => controller.abort();
  }, []);
  if (!trends?.items.length) return null;
  return (
    <section className="trends-block" aria-labelledby="home-trends">
      <div>
        <h3 id="home-trends" className="home-label">연구 동향 · 새 논문</h3>
        <Link to="/trends" aria-label="연구 동향 전체 보기">전체 보기</Link>
      </div>
      <ul>
        {trends.items.map(item => (
          <li key={item.arxiv_id}>
            <a href={arxivUrl(item.arxiv_id)} target="_blank" rel="noopener noreferrer" lang="en">{item.title}</a>
            {item.summary_ko && <p>{item.summary_ko}</p>}
            <small>arXiv · {dayLabel(item.published_date)} 제출</small>
          </li>
        ))}
      </ul>
    </section>
  );
}
