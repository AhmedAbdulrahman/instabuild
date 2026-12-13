import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { CardBadges } from '../../../src/components/views/board-view/components/kanban-card/card-badges';
import { TooltipProvider } from '../../../src/components/ui/tooltip';
import type { Feature } from '@instabuild/types';

describe('CardBadges', () => {
  it('renders merge conflict warning badge when status is conflicted', () => {
    const feature = {
      id: 'feature-1',
      status: 'conflicted',
      error: undefined,
    } as unknown as Feature;

    render(
      <TooltipProvider>
        <CardBadges feature={feature} />
      </TooltipProvider>
    );

    expect(screen.getByTestId('merge-conflict-badge-feature-1')).toBeInTheDocument();
  });

  it('does not render badges when there is no error and no merge conflict', () => {
    const feature = {
      id: 'feature-2',
      status: 'backlog',
      error: undefined,
    } as unknown as Feature;

    const { container } = render(
      <TooltipProvider>
        <CardBadges feature={feature} />
      </TooltipProvider>
    );

    expect(container).toBeEmptyDOMElement();
  });

  it('shows the error on a Failed card, not only in a tooltip', () => {
    const feature = {
      id: 'feature-3',
      status: 'failed',
      error: 'Provider returned 500 and the Run was cut short',
    } as unknown as Feature;

    render(
      <TooltipProvider>
        <CardBadges feature={feature} />
      </TooltipProvider>
    );

    expect(screen.getByTestId('failed-error-feature-3')).toHaveTextContent(
      'Provider returned 500 and the Run was cut short'
    );
  });
});
