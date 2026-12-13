import { Link } from 'react-router-dom';
import './SiteFooter.css';

// Maintainer profile links shown site-wide for service credibility.
// Keep in sync with the SSR footer (routers/seo.py::_SITE_FOOTER_HTML)
// and the Organization founder's sameAs entries in seo/structuredData.ts.
export const GITHUB_PROFILE_URL = 'https://github.com/KimJiSeong1994';
export const LINKEDIN_PROFILE_URL = 'https://www.linkedin.com/in/jiseong-kim-868218193/';
export const YOUTUBE_CHANNEL_URL = 'https://www.youtube.com/channel/UC_MT1i-VXfY9Mbocwd3qGSw';

export const SITE_FOOTER_BRAND = '© Jiphyeonjeon (집현전)';

// A static file (web-ui/public/privacy/index.html), not a React route: a
// router <Link> would land on the catch-all home route, so it needs a page load.
export const PRIVACY_POLICY_PATH = '/privacy/';

// The whole footer, mirrored byte-for-byte by _SITE_FOOTER_HTML in
// routers/seo.py so crawlers on SSR pages see the same links.
// tests/test_site_footer_sync.py enforces that. Every label here is Korean,
// so every href is too: /ko/introduce/ is served as-is. This used to swap in
// the English /introduce/ off Korean routes, which meant the Korean label
// 서비스 소개 sent readers to an English page from "/" and from /blog.
export const SITE_FOOTER_COLUMNS: {
  heading: string;
  links: { href: string; label: string }[];
}[] = [
  {
    heading: '집현전',
    links: [
      { href: '/', label: '논문 물어보기' },
      { href: '/ko/introduce/', label: '서비스 소개' },
      { href: YOUTUBE_CHANNEL_URL, label: 'YouTube' },
      { href: PRIVACY_POLICY_PATH, label: '개인정보 처리방침' },
    ],
  },
  {
    heading: '블로그',
    links: [
      { href: '/blog', label: '전체 아티클' },
      { href: '/blog#series-index', label: '아티클 시리즈' },
      { href: '/blog/tags', label: '태그 전체 보기' },
    ],
  },
  {
    heading: '만든 사람',
    links: [
      { href: GITHUB_PROFILE_URL, label: 'GitHub' },
      { href: LINKEDIN_PROFILE_URL, label: 'LinkedIn' },
    ],
  },
];

function SiteFooter() {
  return (
    <footer className="site-footer">
      <div className="site-footer-columns">
        {SITE_FOOTER_COLUMNS.map((column) => (
          <nav className="site-footer-column" key={column.heading} aria-label={column.heading}>
            <p className="site-footer-heading">{column.heading}</p>
            <ul className="site-footer-list">
              {column.links.map((link) => (
                <li key={link.href}>
                  {link.href.startsWith('http') ? (
                    <a href={link.href} target="_blank" rel="me noopener noreferrer">
                      {link.label}
                    </a>
                  ) : link.href === PRIVACY_POLICY_PATH ? (
                    <a href={link.href}>{link.label}</a>
                  ) : (
                    <Link to={link.href}>{link.label}</Link>
                  )}
                </li>
              ))}
            </ul>
          </nav>
        ))}
      </div>
      <span className="site-footer-brand">{SITE_FOOTER_BRAND}</span>
    </footer>
  );
}

export default SiteFooter;
