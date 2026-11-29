import { API_BASE_URL, apiFetch } from './client';
import { type ApiSuccessResponse, type Invoice } from '../types';
import { formatRupees } from '../lib/money';

export interface Hall {
  id: string;
  name: string;
}

export interface VenueQuote {
  title: string;
  details: string;
  terms: string;
  totalPaise: number;
  depositPaise: number;
  depositPaidPaise: number;
  acceptedAt: string | null;
  paymentPending: boolean;
  paymentUrl?: string;
  shareToken?: string;
  invoiceNumber?: string;
  linkState?: string;
}

interface EventSlot {
  hallName: string;
  startAt: string;
  endAt: string;
  holdUntil: string;
  status: 'held' | 'confirmed' | 'released' | 'expired' | 'awaiting_review';
  quote: VenueQuote | null;
}

export interface Booking extends EventSlot {
  id: string;
  hallId: string;
  leadName: string | null;
  conversationId: string;
  contactId: string;
}

export interface PublicQuote extends EventSlot {
  businessName: string;
  timeZone: string;
}

interface Calendar {
  halls: Hall[];
  bookings: Booking[];
  hasMore: boolean;
  startDate: string;
  today: string;
  timeZone: string;
}

export interface HoldInput {
  hallId: string;
  conversationId: string;
  start: string;
  end: string;
  holdHours: number;
  requestId: string;
}

export interface QuoteInput {
  invoiceId: string;
  title: string;
  details: string;
  terms: string;
  total: string;
}

export interface WebsiteForm {
  id: string | null;
  accountId: string | null;
  enabled: boolean;
}

export const calendar = (token: string | null, day: string, days: number, skip: number, hall: string) => {
  const query = new URLSearchParams({ days: String(days), skip: String(skip) });
  if (day) query.set('day', day);
  if (hall) query.set('hall', hall);
  return apiFetch<ApiSuccessResponse<Calendar>>('/venue?' + query, { token });
};

export const addHall = (token: string | null, name: string) =>
  apiFetch<ApiSuccessResponse<Hall>>('/venue/halls', { token, method: 'POST', body: { name } });

export const holdSlot = (token: string | null, body: HoldInput) =>
  apiFetch<ApiSuccessResponse<Booking>>('/venue/holds', { token, method: 'POST', body });

export const publishQuote = (token: string | null, id: string, body: QuoteInput) =>
  apiFetch<ApiSuccessResponse<Booking>>('/venue/holds/' + id + '/quote', { token, method: 'POST', body });

export type DepositInvoice = Pick<Invoice, 'id' | 'invoiceNumber' | 'totalPaise' | 'status'>;
export const depositInvoices = (token: string | null, id: string) =>
  apiFetch<ApiSuccessResponse<DepositInvoice[]>>('/venue/holds/' + id + '/deposit-invoices', { token });

export const changeHold = (token: string | null, id: string, action: 'confirm' | 'release') =>
  apiFetch<ApiSuccessResponse<Booking>>('/venue/holds/' + id + '/' + action, { token, method: 'POST' });

export const readWebsiteForm = (token: string | null) =>
  apiFetch<ApiSuccessResponse<WebsiteForm>>('/workspace/website-form', { token });

export const saveWebsiteForm = (token: string | null, body: Omit<WebsiteForm, 'id'>) =>
  apiFetch<ApiSuccessResponse<WebsiteForm>>('/workspace/website-form', { token, method: 'PUT', body });

export const formInfo = (id: string) =>
  apiFetch<ApiSuccessResponse<{ businessName: string; today: string }>>('/public/enquiries/' + encodeURIComponent(id),
    { credentials: 'omit' });

export interface EnquiryInput {
  requestId: string;
  name: string;
  phone: string;
  eventDate: string;
  guestCount: number;
  budget: string;
  details: string;
  source: string;
  website: string;
  consent: boolean;
}

export const submitEnquiry = (id: string, body: EnquiryInput) =>
  apiFetch<ApiSuccessResponse<{ received: boolean }>>('/public/enquiries/' + encodeURIComponent(id),
    { credentials: 'omit', method: 'POST', body });

export const fetchPublicQuote = (token: string, action: 'view' | 'accept' | 'checkout') =>
  apiFetch<ApiSuccessResponse<PublicQuote>>('/public/quotes/' + action,
    { credentials: 'omit', method: 'POST', body: { token } });

export const shareUrl = (path: string) => new URL(path, new URL(API_BASE_URL, window.location.origin).origin).href;

export const formatEventTime = (time: string, timeZone: string) =>
  new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone }).format(new Date(time));

export const rupeesInput = (paise: number) =>
  String(Math.trunc(paise / 100)) + '.' + String(paise % 100).padStart(2, '0');

export const formatPaise = (paise: number) => formatRupees(rupeesInput(paise));

export const BOOKING_STATUS: Record<Booking['status'], string> = {
  held: 'On hold',
  confirmed: 'Confirmed',
  released: 'Released',
  expired: 'Hold expired',
  awaiting_review: 'Deposit under review',
};
