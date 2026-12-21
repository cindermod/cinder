import { notices } from '../admin/settings.mjs';

const marks = {
  info: 'M12 11v6 M12 7v.25',
  success: 'M7 12l3.5 3.5L17 9',
  warning: 'M12 7v6 M12 17v.25',
  critical: 'M8.5 8.5l7 7 M15.5 8.5l-7 7',
};

export default function Announcement({ site, preview = false }) {
  const { announcement, announcementTitle, announcementType: type } = site;
  if (!announcement.trim()) return null;
  return (
    <div
      className="announcement"
      data-notice={type}
      role={preview ? 'group' : type === 'critical' ? 'alert' : 'status'}
    >
      <div>
        <strong>
          <svg
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <circle cx="12" cy="12" r="10" />
            <path d={marks[type]} />
          </svg>
          {notices[type]}
        </strong>
        <div>
          {announcementTitle?.trim() && <b>{announcementTitle.trim()}</b>}
          {announcement.trim()}
        </div>
      </div>
    </div>
  );
}
