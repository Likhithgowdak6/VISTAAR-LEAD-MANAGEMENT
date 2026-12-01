/** The public site's single write: an enquiry. Success means the server stored it. */
import { apiFetch } from '../api/client';
import type { ApiSuccessResponse } from '../types';

export interface InquiryPayload {
  requestId: string;
  kind: 'general' | 'demo' | 'custom_plan' | 'pricing' | 'registration';
  name: string;
  businessName: string;
  email: string;
  phone: string;
  teamSize: '1' | '2-5' | '6-15' | '16-50' | '51+';
  industry: string;
  interestedPlan: 'basic' | 'mid' | 'max' | 'custom' | 'undecided';
  message: string;
  page: string;
  website: string;
  consent: true;
  /** What the visitor chose in the plan builder: requirements, never a price. */
  plan?: {
    billing: 'monthly' | 'yearly';
    requirements: { users: number; whatsappAccounts: number; aiRequests: number };
    features: string[];
    recommendedPlan: 'basic' | 'mid' | 'max' | 'custom';
    recommendation: string;
  };
}

export const submitInquiry = (payload: InquiryPayload) =>
  apiFetch<ApiSuccessResponse<{ received: boolean; reference: string }>>('/public/vistaar-inquiries', {
    method: 'POST',
    body: payload,
    credentials: 'omit',
  });

export const newRequestId = () =>
  (typeof crypto !== 'undefined' && 'randomUUID' in crypto)
    ? crypto.randomUUID()
    : 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, () => Math.floor(Math.random() * 16).toString(16));
