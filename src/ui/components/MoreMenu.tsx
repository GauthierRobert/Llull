// "More" menu (header, on demand): project file actions, underlay, export, theme and the properties panel toggle.
// Its content stays mounted while closed (file inputs and dialogs keep working), only hidden.

import React, { useCallback, useRef, useState } from 'react';
import { classNames } from '@ui/classNames';
import { useLayoutStore } from '@ui/store';
import { useDismiss } from '@ui/hooks/useDismiss';
import { hidApi } from '@ui/input/spaceMouseDevice';
import { useSpaceMouseStore } from '@ui/store/spaceMouseStore';
import { Icon } from '@ui/components/Icon';
import { ThemeToggle } from '@ui/components/ThemeToggle';
import { ProjectIO } from '@ui/components/ProjectIO';
import { ModelExport } from '@ui/components/ModelExport';
import { SaveImageDialog } from '@ui/components/SaveImageDialog';
import { ImageUnderlayImport } from '@ui/components/ImageUnderlayImport';
import { ExchangeImport } from '@ui/components/ExchangeImport';
import { desktopBridge } from '@ui/desktopBridge';

function InspectorToggle(): React.ReactElement {
  const inspectorOpen = useLayoutStore((s) => s.inspectorOpen);
  const toggleInspector = useLayoutStore((s) => s.toggleInspector);
  const label = inspectorOpen ? 'Hide properties panel' : 'Show properties panel';
  return (
    <button type="button" className="menu-item" onClick={toggleInspector} aria-label={label} aria-pressed={inspectorOpen} title={label}>
      <Icon name="panelRight" size={15} />
      Properties panel
    </button>
  );
}

function SpaceMouseItem({ onOpen }: { onOpen: () => void }): React.ReactElement {
  const setSettingsOpen = useSpaceMouseStore((s) => s.setSettingsOpen);
  return (
    <button
      type="button"
      className="menu-item"
      onClick={() => {
        setSettingsOpen(true);
        onOpen();
      }}
    >
      <Icon name="mouse" size={15} />
      Connect a 3D mouse…
    </button>
  );
}

export function MoreMenu(): React.ReactElement {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(rootRef, open, close);
  return (
    <div className="more-menu" ref={rootRef}>
      <button
        type="button"
        className={classNames('more-menu__button', open && 'more-menu__button--open')}
        aria-expanded={open}
        aria-controls="more-menu-panel"
        title="Open, import, export, theme"
        onClick={() => setOpen((value) => !value)}
      >
        File
        <Icon name="chevronDown" size={12} />
      </button>
      <div className="more-menu__panel" id="more-menu-panel" role="group" aria-label="More actions" hidden={!open}>
        <span className="more-menu__title">File</span>
        {/* In the desktop app New / Open / Save belong to the native File menu: it owns the file path, its lock and the saved state. */}
        {desktopBridge() === null && <ProjectIO />}
        <ImageUnderlayImport />
        <ExchangeImport />
        <span className="more-menu__title">Export</span>
        <ModelExport />
        <SaveImageDialog />
        <span className="more-menu__title">View</span>
        <ThemeToggle />
        <InspectorToggle />
        {hidApi() !== null && <SpaceMouseItem onOpen={close} />}
      </div>
    </div>
  );
}
