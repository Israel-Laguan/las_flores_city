import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ChatPanelContext } from '@/components/ChatPanelContext';
import { CritiqueSection } from '../components/ReviewStepSections';

describe('CritiqueSection', () => {
  it('opens the chat for the plan even when there are no annotations', () => {
    const openForPlan = vi.fn();
    render(
      <ChatPanelContext.Provider value={{ isOpen: false, context: null, openWithAnnotation: vi.fn(), openForPlan, close: vi.fn() }}>
        <CritiqueSection planId="plan-1" plan={{}} annotations={[]} />
      </ChatPanelContext.Provider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Open Chat' }));
    expect(openForPlan).toHaveBeenCalledWith('plan-1');
  });
});
