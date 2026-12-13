import { describe, expect, test } from 'bun:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { PermissionAutoAcceptButton } from './PermissionAutoAcceptButton';

const render = (enabled: boolean): string => renderToStaticMarkup(
  React.createElement(PermissionAutoAcceptButton, {
    enabled,
    onToggle: () => {},
    footerIconButtonClass: 'h-7 w-7',
    iconSizeClass: 'h-4 w-4',
  }),
);

describe('PermissionAutoAcceptButton', () => {
  test('off by default look: outline shield and unpressed aria state', () => {
    const markup = render(false);
    expect(markup).toContain('aria-pressed="false"');
    expect(markup).toContain('#oc-shield-check');
    expect(markup).not.toContain('#oc-shield-check-fill');
  });

  test('on: filled shield and pressed aria state', () => {
    const markup = render(true);
    expect(markup).toContain('aria-pressed="true"');
    expect(markup).toContain('#oc-shield-check-fill');
  });

  test('labels state for assistive tech and title', () => {
    const markup = render(true);
    expect(markup).toContain('Auto-accepting extension confirm prompts (on)');
  });
});