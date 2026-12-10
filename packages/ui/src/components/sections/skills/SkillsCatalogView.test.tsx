import { describe, expect, test } from 'bun:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { TooltipProvider } from '@/components/ui/tooltip';
import { SkillsCatalogItems } from './SkillsCatalogView';

const noop = () => undefined;

const ITEMS = [
  { name: 'brave-search', description: 'Brave search skill', directory: 'brave-search' },
  { name: 'plain', description: '', directory: 'plain' },
];

const render = (installed: Array<Array<'project' | 'global'>> = []): string => renderToStaticMarkup(
  <TooltipProvider>
    <SkillsCatalogItems
      items={ITEMS}
      scope="project"
      installedIn={(item) => installed[ITEMS.indexOf(item)] ?? []}
      onInstall={noop}
      installing={null}
    />
  </TooltipProvider>,
);

describe('Skills catalog rows', () => {
  test('renders names, descriptions, and install controls', () => {
    const markup = render();
    expect(markup).toContain('brave-search');
    expect(markup).toContain('Brave search skill');
    expect(markup).toContain('aria-label="Install brave-search in project skills"');
    expect(markup).not.toContain('Installed');
  });

  test('marks skills installed in the selected scope and disables their button', () => {
    const markup = render([['project'], []]);
    expect(markup).toContain('>Installed</button>');
    expect(markup).toContain('disabled=""');
  });

  test('shows where a skill is installed and still offers the selected scope', () => {
    const markup = render([['global'], []]);
    expect(markup).toContain('Installed in Global');
    expect(markup).toContain('Install in Project');
    expect(markup).not.toContain('>Installed</button>');
  });
});
