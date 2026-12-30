import { expect, it, vi } from 'vitest';
import { PhoneBridge } from '../../src/bridge/PhoneBridge';
import { phoneStore } from '../../src/store/PhoneStore';
import { eventBus } from '../../src/utils/EventBus';

it('closes once per click after several visits, and keeps the focus on the close button', () => {
  document.body.innerHTML = '<div id="phone-overlay"><header id="phone-status-bar"></header></div>';
  new PhoneBridge('phone-overlay').destroy(); // an earlier visit
  const bridge = new PhoneBridge('phone-overlay');
  const close = vi.fn();
  eventBus.on('phone:close', close);
  const button = document.querySelector<HTMLButtonElement>('.phone-close')!;

  eventBus.emit('phone:open');
  button.focus();
  eventBus.emit('player:state-loaded', { credits: 80, timeBlocks: 40 });
  expect(document.activeElement).toBe(button);
  expect(document.querySelector('.credits-pill')!.textContent).toBe('80 C$');

  button.click();
  expect(close).toHaveBeenCalledTimes(1);
  expect(phoneStore.getState().isOpen).toBe(false);

  bridge.destroy();
  eventBus.emit('phone:open');
  expect(phoneStore.getState().isOpen).toBe(false);
});
