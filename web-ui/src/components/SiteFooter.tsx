import { Link } from 'react-router-dom';
import './SiteFooter.css';
import { SITE_FOOTER_BRAND, SITE_FOOTER_COLUMNS } from './siteFooterData';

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
