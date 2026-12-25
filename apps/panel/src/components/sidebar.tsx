'use client';

import type { Route } from 'next';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { type ReactNode, useState } from 'react';
import { SeverityBars } from './badges';
import { Icon, type IconName } from './icons';
import { Logo } from './logo';

export interface SidebarProject {
  id: string;
  name: string;
  /** The severity of its worst open incident. */
  worst: string | undefined;
}

interface SidebarProps {
  projects: SidebarProject[];
  openIncidents: number;
  chat: boolean;
  /** The person, the theme and signing out. */
  children: ReactNode;
}

export function Sidebar({ projects, openIncidents, chat, children }: SidebarProps) {
  const pathname = usePathname();
  // Remembers the page the menu was opened on, so going to another one closes it.
  const [openedOn, setOpenedOn] = useState<string>();
  const open = openedOn === pathname;

  const item = (href: Route, label: string, icon: IconName, count?: number) => {
    const current = href === '/' ? pathname === '/' : pathname.startsWith(href);
    return (
      <li>
        <Link href={href} aria-current={current ? 'page' : undefined}>
          <Icon name={icon} />
          {label}
          {count !== undefined && count > 0 && (
            <span className="count" aria-label={`${count} open`}>
              {count}
            </span>
          )}
        </Link>
      </li>
    );
  };

  return (
    <header className={`sidebar${open ? ' open' : ''}`}>
      <div className="sidebar-top">
        <Link href="/" className="brand">
          <Logo />
        </Link>
        <button
          type="button"
          className="menu-button"
          aria-expanded={open}
          aria-controls="menu"
          onClick={() => {
            setOpenedOn(open ? undefined : pathname);
          }}
        >
          <Icon name={open ? 'close' : 'menu'} />
          Menu
        </button>
      </div>
      <div className="sidebar-body" id="menu">
        <nav aria-label="Main">
          <ul>
            {item('/', 'Overview', 'overview')}
            {item('/incidents', 'Incidents', 'incidents', openIncidents)}
            {chat && item('/chat', 'Chat', 'chat')}
            {item('/config', 'Configuration', 'config')}
          </ul>
        </nav>
        {projects.length > 0 && (
          <nav aria-labelledby="sidebar-projects" className="sidebar-projects">
            <h2 id="sidebar-projects">Projects</h2>
            <ul>
              {projects.map((project) => (
                <li key={project.id}>
                  <Link
                    href={`/projects/${project.id}`}
                    aria-current={pathname === `/projects/${project.id}` ? 'page' : undefined}
                  >
                    <span className="name">{project.name}</span>
                    {project.worst && (
                      <span className={`mark ${project.worst}`} title={`Worst: ${project.worst}`}>
                        <SeverityBars severity={project.worst} />
                      </span>
                    )}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
        )}
        <div className="sidebar-foot">{children}</div>
      </div>
    </header>
  );
}
