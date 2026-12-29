/**
 * Filtering leads by the Meta lead form that captured them.
 *
 * The form ID is what is sent and compared; the label is only what is read. Two forms called
 * "Wedding enquiry" are two forms, and picking one must never fetch the other.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as endpointsApi from '../api/endpoints';
import { PERMISSIONS } from '../lib/permissions';
import LeadsPage from '../pages/LeadsPage';
import { AUTH_PAYLOAD, renderAuthed } from './lead-helpers';

// Tests may use `any` for Vitest mocks of untyped endpoint modules.
const endpoints = endpointsApi as any;

vi.mock('../api/endpoints');

const form = (formId: string, label: string, count: number) => ({ formId, formName: label, pageName: null, label, count });
const FORMS = [form('111', 'Wedding enquiry', 73), form('222', 'Corporate shoots', 4), form('333', 'Form 333', 1)];
const rows = (count: number) => Array.from({ length: count }, (_, index) => ({
  id: `lead-${index}`, displayName: `Lead ${index}`, stage: 'new', tags: [], summary: null, lastMessagePreview: null, lastMessageAt: null,
}));

const lastList = () => endpoints.listConversations.mock.lastCall[0];
const lastForms = () => endpoints.listLeadForms.mock.lastCall[0];
const trigger = () => screen.getByRole('button', { name: /^Lead form/ });
const openMenu = () => { fireEvent.click(trigger()); return screen.getByRole('menu', { name: 'Lead form' }); };
const choose = async (name: RegExp) => {
  openMenu();
  fireEvent.click(await screen.findByRole('menuitemcheckbox', { name }));
};
const renderLoaded = async () => {
  renderAuthed(<LeadsPage onOpenLead={vi.fn()} />);
  await screen.findByText('Lead 0');
  await waitFor(() => expect(endpoints.listLeadForms).toHaveBeenCalled());
};

beforeEach(() => {
  endpoints.refresh.mockResolvedValue(AUTH_PAYLOAD({ role: 'admin', permissions: [PERMISSIONS.CONVERSATIONS_READ_ALL] }));
  endpoints.listStages.mockResolvedValue({ data: [] });
  endpoints.listTags.mockResolvedValue({ data: [] });
  endpoints.listConversations.mockResolvedValue({ data: rows(1) });
  endpoints.listLeadForms.mockResolvedValue({ data: FORMS });
});

afterEach(() => { vi.clearAllMocks(); });

describe('the Lead form filter', () => {
  it('starts on "Any form" and asks for the list exactly as before', async () => {
    await renderLoaded();
    expect(lastList()).not.toHaveProperty('metaFormId');
    const menu = openMenu();
    expect(within(menu).getByText('Meta ads')).toBeInTheDocument();
    expect(within(menu).getByRole('menuitemcheckbox', { name: 'Any form' })).toBeChecked();
    expect(await within(menu).findByRole('menuitemcheckbox', { name: /Wedding enquiry\s*73/ })).not.toBeChecked();
  });

  it('filters on the form ID and names the chosen form', async () => {
    await renderLoaded();
    await choose(/Corporate shoots/);
    await waitFor(() => expect(lastList().metaFormId).toBe('222'));
    expect(trigger()).toHaveTextContent('Corporate shoots');
    expect(screen.getByTitle('Corporate shoots')).toBeInTheDocument();
  });

  it('shows a form known only by its ID', async () => {
    await renderLoaded();
    await choose(/Form 333/);
    await waitFor(() => expect(lastList().metaFormId).toBe('333'));
  });

  it('keeps two forms with one name apart', async () => {
    endpoints.listLeadForms.mockResolvedValue({ data: [form('111', 'Wedding enquiry', 2), form('999', 'Wedding enquiry', 5)] });
    await renderLoaded();
    await choose(/Wedding enquiry\s*5/);
    await waitFor(() => expect(lastList().metaFormId).toBe('999'));
    await choose(/Wedding enquiry\s*2/);
    await waitFor(() => expect(lastList().metaFormId).toBe('111'));
  });

  it('combines with search, stage, type and AI, and clears on its own', async () => {
    await renderLoaded();
    fireEvent.click(screen.getByRole('button', { name: 'Qualified' }));
    fireEvent.change(screen.getByLabelText('Search leads by name'), { target: { value: 'riya' } });
    fireEvent.click(screen.getByRole('button', { name: /^Type/ }));
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: /^Enquiries/ }));
    fireEvent.click(screen.getByRole('button', { name: /^AI/ }));
    fireEvent.click(screen.getByRole('menuitemcheckbox', { name: /^AI paused/ }));
    await choose(/Wedding enquiry/);

    const others = { kind: 'lead', stage: 'qualified', search: 'riya', enquiryClass: 'enquiry', aiStatus: 'ai_paused' };
    await waitFor(() => expect(lastList()).toMatchObject({ ...others, metaFormId: '111' }));
    // The counts use the same filters, but never the chosen form.
    await waitFor(() => expect(lastForms()).toMatchObject(others));
    expect(lastForms()).not.toHaveProperty('metaFormId');

    await choose(/^Any form/);
    await waitFor(() => expect(lastList()).not.toHaveProperty('metaFormId'));
    expect(lastList()).toMatchObject(others);
  });

  it('is cleared by the shared Clear button too', async () => {
    await renderLoaded();
    await choose(/Wedding enquiry/);
    await waitFor(() => expect(lastList().metaFormId).toBe('111'));
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    await waitFor(() => expect(lastList()).not.toHaveProperty('metaFormId'));
  });

  it('goes back to page one, and does not recount for a page or form change', async () => {
    endpoints.listConversations.mockResolvedValue({ data: rows(50) });
    await renderLoaded();
    const counted = endpoints.listLeadForms.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
    await waitFor(() => expect(lastList().skip).toBe(50));
    await choose(/Wedding enquiry/);
    await waitFor(() => expect(lastList()).toMatchObject({ metaFormId: '111', skip: 0 }));
    expect(endpoints.listLeadForms).toHaveBeenCalledTimes(counted);
  });

  it('keeps a chosen form that the other filters leave empty, with a count of 0', async () => {
    await renderLoaded();
    await choose(/Corporate shoots/);
    endpoints.listLeadForms.mockResolvedValue({ data: [FORMS[0]] });
    fireEvent.click(screen.getByRole('button', { name: 'Qualified' }));
    await waitFor(() => expect(lastList()).toMatchObject({ metaFormId: '222', stage: 'qualified' }));
    openMenu();
    expect(await screen.findByRole('menuitemcheckbox', { name: /Corporate shoots\s*0/ })).toBeChecked();
    expect(trigger()).toHaveTextContent('Corporate shoots');
  });

  it('ignores a slow answer for filters that have since changed', async () => {
    let answerFirst: (value: unknown) => void = () => undefined;
    endpoints.listLeadForms.mockReturnValueOnce(new Promise((resolve) => { answerFirst = resolve; }));
    await renderLoaded();
    openMenu();
    expect(screen.getByText('Loading lead forms…')).toBeInTheDocument();
    endpoints.listLeadForms.mockResolvedValue({ data: [FORMS[1]] });
    fireEvent.click(screen.getByRole('button', { name: 'Qualified' }));
    await screen.findByRole('menuitemcheckbox', { name: /Corporate shoots\s*4/ });
    answerFirst({ data: [FORMS[0]] });
    await Promise.resolve();
    expect(screen.queryByText('Wedding enquiry')).not.toBeInTheDocument();
  });

  it('still lists the leads when the forms cannot be loaded, and can retry', async () => {
    endpoints.listLeadForms.mockRejectedValue(new Error('nope'));
    await renderLoaded();
    openMenu();
    const retry = await screen.findByRole('menuitem', { name: /Unable to load lead forms/ });
    expect(screen.getByText('Lead 0')).toBeInTheDocument();
    endpoints.listLeadForms.mockResolvedValue({ data: FORMS });
    fireEvent.click(retry);
    expect(await screen.findByRole('menuitemcheckbox', { name: /Wedding enquiry/ })).toBeInTheDocument();
  });

  it('says when there are no forms, and when only the filters hide them', async () => {
    endpoints.listLeadForms.mockResolvedValue({ data: [] });
    await renderLoaded();
    openMenu();
    expect(await screen.findByText('No lead forms yet')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Qualified' }));
    expect(await screen.findByText('No lead forms match these filters')).toBeInTheDocument();
  });
});

describe('the requests themselves', () => {
  it('leaves the form out of the URL until one is chosen', async () => {
    const real = await vi.importActual<typeof endpointsApi>('../api/endpoints');
    const fetchMock = vi.fn().mockImplementation(() => Promise.resolve(new Response('{"data":[]}', { status: 200, headers: { 'content-type': 'application/json' } })));
    vi.stubGlobal('fetch', fetchMock);
    try {
      await real.listConversations({ kind: 'lead', limit: 50, skip: 0 });
      await real.listConversations({ kind: 'lead', metaFormId: '111' });
      await real.listLeadForms({ kind: 'lead', stage: 'new', needsAttention: false, search: ' ' });
    } finally {
      vi.unstubAllGlobals();
    }
    const urls = fetchMock.mock.calls.map(([url]) => String(url).replace(/^.*\/conversations/, '/conversations'));
    expect(urls).toEqual(['/conversations?kind=lead&limit=50&skip=0', '/conversations?kind=lead&metaFormId=111', '/conversations/meta/lead-forms?kind=lead&stage=new']);
  });
});
