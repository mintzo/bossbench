import { flushSync } from 'react-dom';
import { reducedMotionQuery } from './motion';

function visibleCard(id: string | undefined) {
  if (!id) return;
  const card = document.querySelector<HTMLElement>(`.task-card[data-task-id="${CSS.escape(id)}"]`);
  const lanes = card?.closest('.populated-lanes')?.getBoundingClientRect();
  const workspace = card?.closest('.workspace-content')?.getBoundingClientRect();
  if (!card || !lanes || !workspace) return;
  const rect = card.getBoundingClientRect();
  if (rect.left < lanes.right && rect.right > lanes.left &&
      rect.top < workspace.bottom && rect.bottom > workspace.top) return card;
}

export function transitionTask(direction: 'open' | 'close', cardId: string | undefined, update: () => void) {
  if (!document.startViewTransition || window.matchMedia(reducedMotionQuery).matches) {
    update();
    return;
  }

  // Only the board side of the transition shares the drawer's name. Look up the
  // return card after closing, since a live task may have moved to another lane.
  let card = direction === 'open' ? visibleCard(cardId) : undefined;
  if (card) card.dataset.taskHero = direction;
  // The browser captures the old frame before mounting the dialog's key handler.
  let dismissed = false;
  const dismissPendingOpen = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && !event.defaultPrevented) {
      dismissed = true;
      transition.skipTransition();
    }
  };
  const transition = document.startViewTransition({
    types: [`task-${direction}`],
    update() {
      document.removeEventListener('keydown', dismissPendingOpen);
      if (card?.dataset.taskHero === direction) delete card.dataset.taskHero;
      if (dismissed) return;
      flushSync(update);
      if (direction === 'close') {
        card = visibleCard(cardId);
        if (card) card.dataset.taskHero = direction;
      }
    },
  });
  if (direction === 'open') document.addEventListener('keydown', dismissPendingOpen);
  void transition.finished.then(() => {
    if (card?.dataset.taskHero === direction) delete card.dataset.taskHero;
  });
}
