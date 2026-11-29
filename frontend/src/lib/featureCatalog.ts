/**
 * The feature catalog, VERBATIM from crm-api/app/feature_catalog.json.
 *
 * Copied rather than imported because each service builds from its own directory. featureCatalog.test.ts asserts
 * the two stay identical, so editing one without the other fails the build.
 */
export const FEATURE_CATALOG = {
  "version": 1,
  "features": [
    {
      "key": "leads",
      "label": "Lead management",
      "group": "Core CRM",
      "description": "Leads, pipeline stages, tags, notes and the lead detail view.",
      "core": true,
      "requires": []
    },
    {
      "key": "whatsapp",
      "label": "WhatsApp inbox",
      "group": "Messaging",
      "description": "Connect WhatsApp numbers, read and reply in the shared inbox.",
      "core": false,
      "requires": []
    },
    {
      "key": "team",
      "label": "Team management",
      "group": "Workspace",
      "description": "Invite, edit, disable and reset team members.",
      "core": false,
      "requires": []
    },
    {
      "key": "ai_knowledge",
      "label": "AI Knowledge Base",
      "group": "AI",
      "description": "The facts, prices and policies the AI is allowed to use when it replies.",
      "core": false,
      "requires": []
    },
    {
      "key": "templates",
      "label": "Message templates",
      "group": "Messaging",
      "description": "Saved and AI-generated reply templates.",
      "core": false,
      "requires": []
    },
    {
      "key": "reminders",
      "label": "Reminders and tasks",
      "group": "Core CRM",
      "description": "Follow-up tasks and reminders for the team.",
      "core": false,
      "requires": []
    },
    {
      "key": "instagram",
      "label": "Instagram DMs and automation",
      "group": "Messaging",
      "description": "Instagram DMs in the inbox, manual replies, welcome and keyword auto-replies.",
      "core": false,
      "requires": []
    },
    {
      "key": "ai_followups",
      "label": "AI sales follow-ups",
      "group": "AI",
      "description": "The AI follows up with quiet leads automatically over WhatsApp.",
      "core": false,
      "requires": [
        "whatsapp"
      ]
    },
    {
      "key": "website_enquiries",
      "label": "Website enquiries",
      "group": "Growth",
      "description": "A public enquiry form that creates leads directly in the CRM.",
      "core": false,
      "requires": []
    },
    {
      "key": "venue_bookings",
      "label": "Venue bookings",
      "group": "Venue",
      "description": "Halls, date holds and the booking calendar.",
      "core": false,
      "requires": []
    },
    {
      "key": "billing",
      "label": "Billing and invoices",
      "group": "Revenue",
      "description": "GST invoices, payment recording and Razorpay payment links.",
      "core": false,
      "requires": []
    },
    {
      "key": "quotes",
      "label": "Customer quotes and deposits",
      "group": "Venue",
      "description": "Shareable quotes on a venue hold, with a deposit invoice collected online.",
      "core": false,
      "requires": [
        "venue_bookings",
        "billing"
      ]
    },
    {
      "key": "sales_reports",
      "label": "Advanced sales reports",
      "group": "Reporting",
      "description": "Sales conversion reporting and the operations report.",
      "core": false,
      "requires": []
    },
    {
      "key": "recurring_invoices",
      "label": "Recurring invoices",
      "group": "Revenue",
      "description": "Retainers and repeating charges generated automatically each period.",
      "core": false,
      "requires": [
        "billing"
      ]
    },
    {
      "key": "conversions_api",
      "label": "Meta Conversions API",
      "group": "Growth",
      "description": "Report qualified leads and real payments back to Meta for ad optimisation.",
      "core": false,
      "requires": []
    },
    {
      "key": "full_reporting",
      "label": "Full reporting and exports",
      "group": "Reporting",
      "description": "CSV exports and the attention report across the whole workspace.",
      "core": false,
      "requires": [
        "sales_reports"
      ]
    }
  ],
  "defaultPlans": [
    {
      "key": "basic",
      "name": "Basic",
      "tagline": "One team, one WhatsApp number, the essentials.",
      "order": 1,
      "features": [
        "leads",
        "whatsapp",
        "team",
        "ai_knowledge",
        "templates",
        "reminders"
      ],
      "limits": {
        "users": 5,
        "whatsappAccounts": 1,
        "aiRequests": 1000
      }
    },
    {
      "key": "mid",
      "name": "Mid",
      "tagline": "Instagram, venue bookings, quotes and AI follow-ups.",
      "order": 2,
      "features": [
        "leads",
        "whatsapp",
        "team",
        "ai_knowledge",
        "templates",
        "reminders",
        "instagram",
        "ai_followups",
        "website_enquiries",
        "venue_bookings",
        "billing",
        "quotes",
        "sales_reports"
      ],
      "limits": {
        "users": 10,
        "whatsappAccounts": 2,
        "aiRequests": 5000
      }
    },
    {
      "key": "max",
      "name": "Max",
      "tagline": "Every feature, with room to grow.",
      "order": 3,
      "features": [
        "leads",
        "whatsapp",
        "team",
        "ai_knowledge",
        "templates",
        "reminders",
        "instagram",
        "ai_followups",
        "website_enquiries",
        "venue_bookings",
        "billing",
        "quotes",
        "sales_reports",
        "recurring_invoices",
        "conversions_api",
        "full_reporting"
      ],
      "limits": {
        "users": 25,
        "whatsappAccounts": 5,
        "aiRequests": 20000
      }
    }
  ]
} as const;

export type FeatureKey = (typeof FEATURE_CATALOG)["features"][number]["key"];
export type PlanKey = (typeof FEATURE_CATALOG)["defaultPlans"][number]["key"];

export const FEATURE_KEYS = FEATURE_CATALOG.features.map((feature) => feature.key) as readonly FeatureKey[];
export const PLAN_KEYS = FEATURE_CATALOG.defaultPlans.map((plan) => plan.key) as readonly PlanKey[];
export const CORE_FEATURES: ReadonlySet<string> = new Set(
  FEATURE_CATALOG.features.filter((feature) => feature.core).map((feature) => feature.key),
);
