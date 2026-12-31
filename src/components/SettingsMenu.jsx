import { Button, Menu, MenuButton, MenuItem, MenuList } from '@chakra-ui/react';
import { FaChevronDown, FaCog } from 'react-icons/fa';

export default function SettingsMenu({ authStatus, isAdminView }) {
  const connections = isAdminView && authStatus?.isAdmin && authStatus.oauthEnabled;
  if (!connections && !authStatus?.multiUser) return null;
  return <Menu placement="bottom-end">
    <MenuButton as={Button} size="sm" rightIcon={<FaChevronDown size={10} />} leftIcon={<FaCog />}>
      Settings
    </MenuButton>
    <MenuList zIndex="dropdown">
      {connections && <MenuItem as="a" href="/oauth/connections">Connected Applications</MenuItem>}
      {authStatus?.multiUser && <MenuItem as="a" href="/security">Security</MenuItem>}
    </MenuList>
  </Menu>;
}
