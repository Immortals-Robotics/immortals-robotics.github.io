// Site-wide constants. Edit here, not in components.

export const SITE = {
  name: 'Immortals',
  fullName: 'Immortals Robotics',
  tagline: 'RoboCup Small Size League team since 2008',
  description:
    'Immortals is a RoboCup Small Size League (SSL) robot soccer team, founded in 2008 and competing internationally since RoboCup 2009.',
  email: 'team@immortals.dev',
  /** The league's own site. */
  league: 'https://ssl.robocup.org/',
};

export const NAV: { href: string; label: string }[] = [
  { href: '/hardware/', label: 'Hardware' },
  { href: '/software/', label: 'Software' },
  { href: '/results/', label: 'Results' },
  { href: '/publications/', label: 'Publications' },
  { href: '/team/', label: 'Team' },
  { href: '/sponsors/', label: 'Sponsors' },
];

export const mailto = (subject?: string) =>
  `mailto:${SITE.email}${subject ? `?subject=${encodeURIComponent(subject)}` : ''}`;
