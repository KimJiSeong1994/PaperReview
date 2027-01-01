import { Link } from 'react-router-dom';
import './SiteFooter.css';
import { PRIVACY_POLICY_PATH, SITE_FOOTER_BRAND, SITE_FOOTER_COLUMNS, SITE_FOOTER_COLUMNS_EN } from './siteFooterData';

function SiteFooter({ locale = 'ko' }: { locale?: 'ko' | 'en' }) {
  const columns = locale === 'en' ? SITE_FOOTER_COLUMNS_EN : SITE_FOOTER_COLUMNS;

  return (
    <footer className="site-footer" lang={locale}>
      <div className="site-footer-columns">
        {columns.map((column) => (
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
