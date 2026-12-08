import { EditorShell } from './editor/EditorShell.js';
import { DEMO_WORKSPACE_FIXTURE } from './editor/demo-fixture.js';

function resolveOptInDemoFixture() {
  if (typeof window === 'undefined') return null;
  const params = new URLSearchParams(window.location.search);
  return params.get('fixture') === 'demo' ? DEMO_WORKSPACE_FIXTURE : null;
}

export function App() {
  return <EditorShell initialProject={resolveOptInDemoFixture()} />;
}
