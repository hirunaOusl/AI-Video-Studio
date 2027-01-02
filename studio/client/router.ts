import type {MouseEvent} from 'react';
import {useEffect, useState} from 'react';

type UnsavedChangesGuard = () => boolean;

let activeUnsavedChangesGuard: UnsavedChangesGuard | null = null;
let confirmedNavigationPath: string | null = null;

export const registerUnsavedChangesGuard = (
  guard: UnsavedChangesGuard,
): (() => void) => {
  const previous = activeUnsavedChangesGuard;
  activeUnsavedChangesGuard = guard;
  return () => {
    if (activeUnsavedChangesGuard === guard) {
      activeUnsavedChangesGuard = previous;
    }
  };
};

const confirmUnsavedChangesNavigation = (): boolean => {
  return activeUnsavedChangesGuard === null
    ? true
    : activeUnsavedChangesGuard();
};

export const navigateTo = (path: string): void => {
  if (window.location.pathname === path) {
    return;
  }
  if (!confirmUnsavedChangesNavigation()) {
    return;
  }
  confirmedNavigationPath = path;
  window.history.pushState({}, '', path);
  window.dispatchEvent(new PopStateEvent('popstate'));
};

export const handleAppLink = (
  event: MouseEvent<HTMLAnchorElement>,
  path: string,
): void => {
  if (
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  ) {
    return;
  }
  event.preventDefault();
  navigateTo(path);
};

export const useAppPath = (): string => {
  const [path, setPath] = useState(() => window.location.pathname);

  useEffect(() => {
    const onPopState = (): void => {
      const nextPath = window.location.pathname;
      if (nextPath === path) {
        return;
      }
      if (confirmedNavigationPath === nextPath) {
        confirmedNavigationPath = null;
        setPath(nextPath);
        return;
      }
      if (!confirmUnsavedChangesNavigation()) {
        window.history.pushState({}, '', path);
        return;
      }
      setPath(nextPath);
    };
    window.addEventListener('popstate', onPopState);
    return () => {
      window.removeEventListener('popstate', onPopState);
    };
  }, [path]);

  return path;
};
