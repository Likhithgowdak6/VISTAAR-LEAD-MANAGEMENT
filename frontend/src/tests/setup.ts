import '@testing-library/jest-dom/vitest';
import { configure } from '@testing-library/react';

// The CRM shell and the public site are lazy chunks; a cold test run can take over a second to load one.
configure({ asyncUtilTimeout: 5000 });
