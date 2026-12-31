import { it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ChakraProvider } from '@chakra-ui/react';
import SettingsMenu from './SettingsMenu';

const render = (status, admin = true) => renderToStaticMarkup(<ChakraProvider>
  <SettingsMenu authStatus={status} isAdminView={admin} />
</ChakraProvider>);

it('groups existing links under Settings and respects mode and permissions', () => {
  const auth = { multiUser: true, isAdmin: true, oauthEnabled: true };
  const html = render(auth);
  for (const label of ['Settings', 'Connected Applications', '/oauth/connections', '/security']) expect(html).toContain(label);
  expect(render(auth, false)).toContain('/security');
  expect(render(auth, false)).not.toContain('/oauth/connections');
  expect(render({ ...auth, isAdmin: false })).not.toContain('/oauth/connections');
  expect(render({ ...auth, oauthEnabled: false })).not.toContain('/oauth/connections');
  expect(render({})).not.toContain('Settings');
});
