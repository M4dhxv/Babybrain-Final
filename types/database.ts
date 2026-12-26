/**
 * BabyBrain Phase 1 — database types.
 *
 * Hand-maintained to exactly match supabase/migrations (the hosted
 * schema). Written in the same shape `supabase gen types typescript`
 * produces so it can be swapped for generated output later:
 *   npx supabase gen types typescript --db-url "$SUPABASE_DB_URL" > types/database.ts
 * (requires Docker or a Supabase access token; keep the domain
 * aliases at the bottom of this file when regenerating.)
 *
 * Write-access is enforced by RLS, not by these types — e.g. clients
 * can only UPDATE notifications.read_at (column-level grant), and
 * activities/sessions/recommendations are service-role/SQL-only.
 */

export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[];

export type PreferredDay = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';
export type PreferredTime = 'morning' | 'afternoon' | 'evening';
export type Gender = 'male' | 'female' | 'other' | 'unspecified';
export type BookingStatus = 'pending' | 'confirmed' | 'cancelled' | 'completed' | 'waitlisted';
/** One question a parent is asked on a Wix event's booking page. */
export interface WixFormQuestion {
  name: string;
  label: string;
  mandatory: boolean;
  controlType?: string;
  inputType?: string;
  options?: string[];
  multi?: boolean;
}

export type PaymentStatus = 'none' | 'paid' | 'refunded';
export type ProviderRole = 'owner' | 'manager' | 'staff';
export type ProviderStatus = 'draft' | 'pending' | 'active' | 'suspended';
// 'premium' is a legacy value from before the Plans page's pro/premium
// rename (see vendor's lib/plans.ts) — pre-existing rows can still carry it.
export type SubscriptionPlan = 'free' | 'growth' | 'pro' | 'premium';
/** Who absorbs Stripe's processing fee on a booking. */
export type FeePayer = 'platform' | 'vendor';
export type EarningSource = 'booking' | 'package' | 'monthly';
export type EarningStatus =
  | 'pending'         // in the vendor's Stripe balance, not yet paid out
  | 'in_transit'      // Stripe has a payout on the way
  | 'paid_out'        // landed in their bank
  | 'platform_owed'   // BabyBrain collected it; settled off-Stripe
  | 'refunded';
export type VendorCategory =
  | 'baby-toddler-classes' | 'playspaces' | 'camps-holiday'
  | 'community-events' | 'mum-bub-exercise' | 'other';
export type EmailStatus = 'pending' | 'sent' | 'skipped' | 'failed';
export type SortOption = 'popular' | 'rating' | 'distance';

export type Database = {
  public: {
    Tables: {
      parent_profiles: {
        Row: {
          id: string;
          full_name: string;
          email: string;
          phone: string | null;
          postal_code: string | null;
          latitude: number | null;
          longitude: number | null;
          onboarding_completed_at: string | null;
          terms_accepted_at: string | null;
          terms_version: string | null;
          marketing_consent_at: string | null;
          marketing_consent_withdrawn_at: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id: string;
          email: string;
          full_name?: string;
          phone?: string | null;
          postal_code?: string | null;
          latitude?: number | null;
          longitude?: number | null;
          onboarding_completed_at?: string | null;
          terms_accepted_at?: string | null;
          terms_version?: string | null;
          marketing_consent_at?: string | null;
          marketing_consent_withdrawn_at?: string | null;
        };
        Update: {
          full_name?: string;
          phone?: string | null;
          postal_code?: string | null;
          latitude?: number | null;
          longitude?: number | null;
          onboarding_completed_at?: string | null;
          terms_accepted_at?: string | null;
          terms_version?: string | null;
          marketing_consent_at?: string | null;
          marketing_consent_withdrawn_at?: string | null;
        };
              Relationships: [];
      };
      user_preferences: {
        Row: {
          user_id: string;
          preferred_days: PreferredDay[];
          preferred_times: PreferredTime[];
          budget_min: number | null;
          budget_max: number | null;
          interests: string[];
          updated_at: string;
        };
        Insert: {
          user_id: string;
          preferred_days?: PreferredDay[];
          preferred_times?: PreferredTime[];
          budget_min?: number | null;
          budget_max?: number | null;
          interests?: string[];
        };
        Update: {
          preferred_days?: PreferredDay[];
          preferred_times?: PreferredTime[];
          budget_min?: number | null;
          budget_max?: number | null;
          interests?: string[];
        };
              Relationships: [
          {
            foreignKeyName: 'user_preferences_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: true;
            referencedRelation: 'parent_profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      children: {
        Row: {
          id: string;
          parent_id: string;
          name: string;
          date_of_birth: string;
          gender: Gender;
          interests: string[];
          notes: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          parent_id: string;
          name: string;
          date_of_birth: string;
          gender?: Gender;
          interests?: string[];
          notes?: string | null;
        };
        Update: {
          name?: string;
          date_of_birth?: string;
          gender?: Gender;
          interests?: string[];
          notes?: string | null;
        };
              Relationships: [
          {
            foreignKeyName: 'children_parent_id_fkey';
            columns: ['parent_id'];
            isOneToOne: false;
            referencedRelation: 'parent_profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      activity_categories: {
        Row: { id: number; slug: string; name: string; sort_order: number };
        Insert: { slug: string; name: string; sort_order?: number };
        Update: { slug?: string; name?: string; sort_order?: number };
              Relationships: [];
      };
      activities: {
        Row: {
          id: string;
          slug: string;
          title: string;
          description: string;
          category_id: number;
          tags: string[];
          provider_name: string;
          age_min_months: number;
          age_max_months: number;
          price: number | null;
          address: string | null;
          postal_code: string | null;
          latitude: number | null;
          longitude: number | null;
          image_urls: string[];
          image_source: 'profile' | 'custom';
          cover_image_url: string | null;
          is_published: boolean;
          rating_avg: number;
          rating_count: number;
          popularity: number;
          provider_id: string | null;
          location_id: string | null;
          // 00175/00176 — a private session at the customer's own home
          // rather than a fixed venue; matches every Explore area filter.
          is_custom_location: boolean;
          custom_location_label: string | null;
          default_capacity: number | null;
          vendor_category: VendorCategory | null;
          requires_medical_disclosure: boolean;
          archived_at: string | null;
          boosted_until: string | null;
          // Directory listings link out to the vendor's own booking page.
          external_booking_url: string | null;
          // Booking-policy flags (migrations 00026/00027).
          bookings_paused: boolean;
          allow_cancellation: boolean;
          allow_rescheduling: boolean;
          cancellation_cutoff_hours: number | null;
          // What a cancellation returns (00099): 'refund' reinstates the
          // credit / issues a make-up token; 'none' is "non-refundable if
          // cancelled". Only in effect while allow_cancellation is true.
          cancellation_refund_mode: 'refund' | 'none';
          booking_cutoff_minutes: number;
          info_request_enabled: boolean;
          info_request_prompt: string | null;
          // 00252: optional second question; absent until that migration is applied.
          info_request_prompt_2?: string | null;
          what_to_bring: string | null;
          confirmation_message: string | null;
          reschedule_cutoff_hours: number | null;
          wix_service_id: string | null;
          wix_resource_id: string | null;
          wix_service_type: 'APPOINTMENT' | 'CLASS' | 'COURSE' | 'EVENT' | null;
          // Set only for wix_service_type = 'EVENT' rows — see
          // lib/wix/events-sync.ts and 00070_wix_events_as_activities.sql.
          // wix_service_id is deliberately left null for these.
          wix_event_id: string | null;
          // Wix-owned columns the vendor has claimed, so the sync leaves them
          // alone (00082). Only VENDOR_OVERRIDABLE_WIX_FIELDS are honoured.
          wix_locked_fields: string[];
          // Wix's own price, mirrored every sync even when `price` is overridden,
          // so the portal can show what Wix currently charges and revert to it.
          wix_price: number | null;
          wix_removed_at: string | null;
          wix_missing_since: string | null;
          wix_form_extra_fields: string[];
          wix_event_blockers: { code: string; vendorMessage: string; parentMessage: string }[];
          wix_event_checked_at: string | null;
          wix_series_id: string | null;
          wix_registration_type: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          slug: string;
          title: string;
          description?: string;
          category_id: number;
          tags?: string[];
          provider_name?: string;
          age_min_months?: number;
          age_max_months?: number;
          price?: number | null;
          address?: string | null;
          postal_code?: string | null;
          latitude?: number | null;
          longitude?: number | null;
          image_urls?: string[];
          image_source?: 'profile' | 'custom';
          cover_image_url?: string | null;
          is_published?: boolean;
          provider_id?: string | null;
          location_id?: string | null;
          is_custom_location?: boolean;
          custom_location_label?: string | null;
          default_capacity?: number | null;
          vendor_category?: VendorCategory | null;
          requires_medical_disclosure?: boolean;
          // Directory listings link out to the vendor's own booking page.
          external_booking_url?: string | null;
          bookings_paused?: boolean;
          allow_cancellation?: boolean;
          allow_rescheduling?: boolean;
          cancellation_cutoff_hours?: number | null;
          cancellation_refund_mode?: 'refund' | 'none';
          booking_cutoff_minutes?: number;
          info_request_enabled?: boolean;
          info_request_prompt?: string | null;
          info_request_prompt_2?: string | null;
          what_to_bring?: string | null;
          confirmation_message?: string | null;
          reschedule_cutoff_hours?: number | null;
          wix_service_id?: string | null;
          wix_resource_id?: string | null;
          wix_service_type?: 'APPOINTMENT' | 'CLASS' | 'COURSE' | 'EVENT' | null;
          wix_form_extra_fields?: string[];
          wix_event_blockers?: { code: string; vendorMessage: string; parentMessage: string }[];
          wix_event_checked_at?: string | null;
          wix_series_id?: string | null;
          wix_registration_type?: string | null;
          wix_event_id?: string | null;
          wix_locked_fields?: string[];
          wix_price?: number | null;
        };
        Update: Partial<Database['public']['Tables']['activities']['Insert']> & {
          archived_at?: string | null;
          boosted_until?: string | null;
          wix_removed_at?: string | null;
          wix_missing_since?: string | null;
        };
              Relationships: [
          {
            foreignKeyName: 'activities_category_id_fkey';
            columns: ['category_id'];
            isOneToOne: false;
            referencedRelation: 'activity_categories';
            referencedColumns: ['id'];
          },
        ];
      };
      activity_sessions: {
        Row: {
          id: string;
          activity_id: string;
          starts_at: string;
          ends_at: string;
          capacity: number | null;
          location_id: string | null;
          status: 'scheduled' | 'cancelled';
          // Added by 00042 so a vendor can say who teaches and in which room.
          teacher_name: string | null;
          price: number | null;
          studio: string | null;
          // Pause bookings on this one session (00091) — independent of
          // activities.bookings_paused, honoured by the booking gate and, for
          // Wix occurrences, by the Wix booking routes (isWixSessionPaused).
          bookings_paused: boolean;
          created_at: string;
          // Wix-sourced sessions only (migrations 00050, 00052) — null for
          // ordinary site-native sessions.
          wix_slot_key: string | null;
          wix_remaining_capacity: number | null;
          // Per-session overrides of the matching activities.* policy field
          // (migration 00133) — null means "inherit the activity default".
          allow_cancellation: boolean | null;
          cancellation_cutoff_hours: number | null;
          cancellation_refund_mode: 'refund' | 'none' | null;
          allow_rescheduling: boolean | null;
          reschedule_cutoff_hours: number | null;
          // Per-session override of activities.booking_cutoff_minutes
          // (migration 00137) — null means "inherit the activity default".
          booking_cutoff_minutes: number | null;
          // Wix Events: which (local) wix_events row this date is (00221).
          wix_event_id: string | null;
          // Marked by the vendor as a trial session (00292).
          is_trial: boolean;
          // Multi-day events: the calendar day this session is (YYYY-MM-DD); null otherwise.
          wix_day: string | null;
        };
        Insert: {
          id?: string;
          activity_id: string;
          starts_at: string;
          ends_at: string;
          capacity?: number | null;
          teacher_name?: string | null;
          price?: number | null;
          studio?: string | null;
          location_id?: string | null;
          status?: 'scheduled' | 'cancelled';
          bookings_paused?: boolean;
          wix_slot_key?: string | null;
          wix_remaining_capacity?: number | null;
          allow_cancellation?: boolean | null;
          cancellation_cutoff_hours?: number | null;
          cancellation_refund_mode?: 'refund' | 'none' | null;
          allow_rescheduling?: boolean | null;
          reschedule_cutoff_hours?: number | null;
          booking_cutoff_minutes?: number | null;
          wix_event_id?: string | null;
          is_trial?: boolean;
          wix_day?: string | null;
        };
        Update: {
          starts_at?: string;
          ends_at?: string;
          capacity?: number | null;
          location_id?: string | null;
          status?: 'scheduled' | 'cancelled';
          bookings_paused?: boolean;
          // Set from Wix by importWixSessionStaff (lib/wix/sync.ts) for
          // Wix-sourced sessions, and by the vendor by hand for site-native
          // ones.
          teacher_name?: string | null;
          wix_slot_key?: string | null;
          wix_remaining_capacity?: number | null;
          allow_cancellation?: boolean | null;
          cancellation_cutoff_hours?: number | null;
          cancellation_refund_mode?: 'refund' | 'none' | null;
          allow_rescheduling?: boolean | null;
          reschedule_cutoff_hours?: number | null;
          booking_cutoff_minutes?: number | null;
          // A series activity's dates are re-pointed and re-stamped by lib/wix/events-series.
          activity_id?: string;
          wix_event_id?: string | null;
          is_trial?: boolean;
          wix_day?: string | null;
        };
              Relationships: [
          {
            foreignKeyName: 'activity_sessions_activity_id_fkey';
            columns: ['activity_id'];
            isOneToOne: false;
            referencedRelation: 'activities';
            referencedColumns: ['id'];
          },
        ];
      };
      favorites: {
        Row: { user_id: string; activity_id: string; created_at: string };
        Insert: { user_id: string; activity_id: string };
        Update: Record<string, never>;
              Relationships: [
          {
            foreignKeyName: 'favorites_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'parent_profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'favorites_activity_id_fkey';
            columns: ['activity_id'];
            isOneToOne: false;
            referencedRelation: 'activities';
            referencedColumns: ['id'];
          },
        ];
      };
      reviews: {
        Row: {
          id: string;
          user_id: string;
          activity_id: string;
          rating: number;
          comment: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          activity_id: string;
          rating: number;
          comment?: string | null;
        };
        Update: { rating?: number; comment?: string | null };
              Relationships: [
          {
            foreignKeyName: 'reviews_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'parent_profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'reviews_activity_id_fkey';
            columns: ['activity_id'];
            isOneToOne: false;
            referencedRelation: 'activities';
            referencedColumns: ['id'];
          },
        ];
      };
      user_recommendations: {
        Row: {
          id: string;
          user_id: string;
          child_id: string;
          activity_id: string;
          score: number;
          reasons: string[];
          computed_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          child_id: string;
          activity_id: string;
          score: number;
          reasons?: string[];
        };
        Update: Record<string, never>;
              Relationships: [
          {
            foreignKeyName: 'user_recommendations_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'parent_profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'user_recommendations_child_id_fkey';
            columns: ['child_id'];
            isOneToOne: false;
            referencedRelation: 'children';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'user_recommendations_activity_id_fkey';
            columns: ['activity_id'];
            isOneToOne: false;
            referencedRelation: 'activities';
            referencedColumns: ['id'];
          },
        ];
      };
      notifications: {
        Row: {
          id: string;
          user_id: string;
          type: string;
          title: string;
          body: string;
          data: Json;
          read_at: string | null;
          email_status: EmailStatus;
          push_status: EmailStatus;
          created_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          type: string;
          title: string;
          body?: string;
          data?: Json;
        };
        Update: { read_at?: string | null; email_status?: EmailStatus; push_status?: EmailStatus };
              Relationships: [
          {
            foreignKeyName: 'notifications_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'parent_profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      push_subscriptions: {
        Row: {
          id: string;
          user_id: string;
          endpoint: string;
          p256dh: string;
          auth: string;
          created_at: string;
        };
        Insert: { user_id: string; endpoint: string; p256dh: string; auth: string };
        Update: { endpoint?: string; p256dh?: string; auth?: string };
        Relationships: [
          {
            foreignKeyName: 'push_subscriptions_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'parent_profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      stream_users: {
        Row: {
          user_id: string;
          stream_user_id: string;
          support_channel_id: string | null;
          created_at: string;
        };
        Insert: {
          user_id: string;
          stream_user_id: string;
          support_channel_id?: string | null;
        };
        Update: { support_channel_id?: string | null };
              Relationships: [
          {
            foreignKeyName: 'stream_users_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: true;
            referencedRelation: 'parent_profiles';
            referencedColumns: ['id'];
          },
        ];
      };
      bookings: {
        Row: {
          id: string;
          user_id: string;
          child_id: string | null;
          session_id: string;
          provider_id: string | null;
          status: BookingStatus;
          waitlist_position: number | null;
          // A vendor promoted this waitlisted booking on a paid class it
          // wasn't paid for (00101) — parent gets "Pay now" even at capacity.
          waitlist_pay_invited: boolean;
          // When a waitlisted seat was claimed via "Pay now" (00197): an
          // unpaid claim goes back to the waitlist 45 minutes after this.
          pending_since: string | null;
          // When the parent last opened Stripe Checkout for this unpaid seat
          // (00229): the stale clean-up counts its 45 minutes from here.
          checkout_started_at: string | null;
          medical_disclosure: string | null;
          info_response: string | null;
          payment_status: PaymentStatus;
          amount: number | null;
          // Make-up credit paid toward this seat, in cents (00276). paid_by_credit = credit covered it all.
          credit_cents: number;
          paid_by_credit: boolean;
          stripe_payment_intent: string | null;
          reminded_at: string | null;
          followed_up_at: string | null;
          created_at: string;
          updated_at: string;
          package_purchase_id: string | null;
          monthly_enrolment_id: string | null;
          monthly_invoice_id: string | null;
          policies_accepted: string[];
          // Manual/guest booking (00026) or, for a multi-child booking
          // (00084), an extra seat — always set to a real name or the
          // literal "Guest" (was "Guest child" until 00238) so the roster never falls back to the
          // parent's own name for a guest seat.
          guest_name: string | null;
          guest_contact: string | null;
          // Groups the seat rows of one multi-child booking (00084). Null =
          // a solo booking. The parent app renders one card per group.
          booking_group_id: string | null;
          wix_booking_id: string | null;
          // Cancellation refund decision (00099): 'refund' = credit/token back,
          // 'none' = withheld. Null until cancelled / for a legacy cancel.
          cancel_refund_mode: 'refund' | 'none' | null;
          cancel_reason: string | null;
          cancelled_by: string | null;
          // Which event_ticket_types row this booking is for — set only when
          // session_id points at a wix_service_type='EVENT' activity's
          // session; wix_booking_id on that same row holds the Wix order
          // number (see 00070_wix_events_as_activities.sql).
          wix_ticket_type_id: string | null;
        };
        Insert: {
          id?: string;
          user_id: string;
          child_id?: string | null;
          session_id: string;
          medical_disclosure?: string | null;
          info_response?: string | null;
          package_purchase_id?: string | null;
          monthly_enrolment_id?: string | null;
          monthly_invoice_id?: string | null;
          policies_accepted?: string[];
          guest_name?: string | null;
          guest_contact?: string | null;
          booking_group_id?: string | null;
          wix_booking_id?: string | null;
          wix_ticket_type_id?: string | null;
          // provider_id / waitlist_position set by trigger either way.
          // status / payment_status: the trigger sets these for normal
          // (non-service-role) inserts and ignores whatever's passed; a
          // service-role caller (Stripe webhook auto-booking a package
          // credit) is trusted to set them itself, since the trigger
          // explicitly skips its own defaults for that path.
          status?: BookingStatus;
          payment_status?: PaymentStatus;
          // Same "service-role is trusted" carve-out as status/payment_status
          // above — needed so an event ticket's local booking mirror can be
          // inserted already-paid/confirmed in one write instead of the
          // insert-then-update two-step native/Wix-Bookings checkout uses
          // (that two-step exists only because THOSE bookings are created
          // before payment; an event ticket's mirror is written after Wix
          // already confirmed the order, so everything is known upfront).
          amount?: number | null;
          stripe_payment_intent?: string | null;
        };
        Update: {
          status?: BookingStatus;
          payment_status?: PaymentStatus;
          amount?: number | null;
          stripe_payment_intent?: string | null;
          wix_booking_id?: string | null;
          guest_name?: string | null;
          booking_group_id?: string | null;
          cancel_refund_mode?: 'refund' | 'none' | null;
          cancel_reason?: string | null;
          cancelled_by?: string | null;
          checkout_started_at?: string | null;
          // Make-up credit (00276): written by the database and the service-role checkout code.
          credit_cents?: number;
          paid_by_credit?: boolean;
          // Only ever written by the service-role client, and only from
          // app/api/wix/bookings/reschedule — the plain reschedule_booking
          // Postgres RPC (00091) moves this via raw SQL as `security
          // definer`, which isn't subject to this type at all. A Wix-linked
          // class's reschedule has to move Wix's own booking first, which
          // means doing the local update from server code instead of the
          // RPC, so this needs to be a legitimate update path now too.
          session_id?: string;
        };
              Relationships: [
          {
            foreignKeyName: 'bookings_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'parent_profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'bookings_child_id_fkey';
            columns: ['child_id'];
            isOneToOne: false;
            referencedRelation: 'children';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'bookings_session_id_fkey';
            columns: ['session_id'];
            isOneToOne: false;
            referencedRelation: 'activity_sessions';
            referencedColumns: ['id'];
          },
        ];
      };
      providers: {
        Row: {
          id: string;
          owner_id: string | null;
          business_name: string;
          slug: string | null;
          description: string;
          vendor_category: VendorCategory | null;
          logo_url: string | null;
          cover_image_url: string | null;
          gallery_urls: string[];
          video_urls: string[];
          contact_email: string | null;
          contact_phone: string | null;
          whatsapp: string | null;
          website: string | null;
          social: Json;
          address: string | null;
          postal_code: string | null;
          latitude: number | null;
          longitude: number | null;
          uen: string | null;
          is_claimed: boolean;
          verification_status: 'unverified' | 'pending' | 'verified';
          status: ProviderStatus;
          stripe_account_id: string | null;
          payouts_enabled: boolean;
          allow_manual_payouts: boolean;
          is_auto_listed: boolean;
          source_url: string | null;
          synced_at: string | null;
          // Derived by the providers_region_trg trigger from postal_code /
          // coordinates — never written directly.
          region: string | null;
          wix_site_id: string | null;
          vendor_terms_accepted_at: string | null;
          booking_messaging_terms_accepted_at: string | null;
          marketing_consent_at: string | null;
          // Pre-booking health declaration scope (00117). Mirrored onto
          // activities.requires_medical_disclosure by trigger.
          medical_disclosure_mode: 'off' | 'all' | 'some';
          medical_disclosure_activity_ids: string[];
          created_at: string;
          updated_at: string;
        };
        Insert: {
          owner_id?: string | null;
          business_name: string;
          slug?: string | null;
          description?: string;
          vendor_category?: VendorCategory | null;
          logo_url?: string | null;
          cover_image_url?: string | null;
          gallery_urls?: string[];
          video_urls?: string[];
          contact_email?: string | null;
          contact_phone?: string | null;
          whatsapp?: string | null;
          website?: string | null;
          social?: Json;
          address?: string | null;
          postal_code?: string | null;
          latitude?: number | null;
          longitude?: number | null;
          uen?: string | null;
          status?: ProviderStatus;
          is_claimed?: boolean;
          verification_status?: 'unverified' | 'pending' | 'verified';
          is_auto_listed?: boolean;
          source_url?: string | null;
          synced_at?: string | null;
          wix_site_id?: string | null;
          vendor_terms_accepted_at?: string | null;
          booking_messaging_terms_accepted_at?: string | null;
          marketing_consent_at?: string | null;
          medical_disclosure_mode?: 'off' | 'all' | 'some';
          medical_disclosure_activity_ids?: string[];
          // Admin-only (migration 00200); the DB rejects it from a signed-in session.
          allow_manual_payouts?: boolean;
        };
        Update: Partial<Database['public']['Tables']['providers']['Insert']> & {
          is_claimed?: boolean;
          verification_status?: 'unverified' | 'pending' | 'verified';
          stripe_account_id?: string | null;
          payouts_enabled?: boolean;
          allow_manual_payouts?: boolean;
          wix_site_id?: string | null;
        };
        Relationships: [];
      };
      // Per-vendor Wix credentials (migration 00053). No RLS policies at
      // all — only the service-role admin client may touch this table, via
      // app/api/vendor/wix-integration.
      provider_wix_credentials: {
        Row: {
          provider_id: string;
          wix_site_id: string;
          wix_api_key: string;
          wix_api_key_preview: string;
          updated_at: string;
        };
        Insert: {
          provider_id: string;
          wix_site_id: string;
          wix_api_key: string;
          wix_api_key_preview: string;
          updated_at?: string;
        };
        Update: {
          wix_site_id?: string;
          wix_api_key?: string;
          wix_api_key_preview?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'provider_wix_credentials_provider_id_fkey';
            columns: ['provider_id'];
            isOneToOne: true;
            referencedRelation: 'providers';
            referencedColumns: ['id'];
          },
        ];
      };
      // Wix Events & Tickets — separate app/API from Bookings (migration
      // 00069). Public read of published/live rows via RLS; every write goes
      // through the service-role admin client (sync, checkout, webhook).
      wix_events: {
        Row: {
          id: string;
          provider_id: string;
          wix_event_id: string;
          title: string;
          slug: string;
          description: string;
          start_date: string;
          end_date: string;
          time_zone_id: string | null;
          location_name: string | null;
          location_type: string | null;
          city: string | null;
          formatted_address: string | null;
          location_tbd: boolean;
          main_image_url: string | null;
          wix_status: string;
          is_published: boolean;
          wix_removed_at: string | null;
          wix_missing_since: string | null;
          form_questions: WixFormQuestion[];
          // Recurring series / registration kind (00221).
          wix_series_id: string | null;
          recurrence_status: string | null;
          registration_type: string;
          registration_status: string | null;
          external_url: string | null;
          rsvp_limit: number | null;
          rsvp_waitlist: boolean;
          rsvp_allows_guests: boolean;
          booking_blockers: { code: string; vendorMessage: string; parentMessage: string }[];
          created_at: string;
          updated_at: string;
        };
        Insert: {
          provider_id: string;
          wix_event_id: string;
          title: string;
          slug?: string;
          description?: string;
          start_date: string;
          end_date: string;
          time_zone_id?: string | null;
          location_name?: string | null;
          location_type?: string | null;
          city?: string | null;
          formatted_address?: string | null;
          location_tbd?: boolean;
          main_image_url?: string | null;
          wix_status?: string;
          is_published?: boolean;
          wix_removed_at?: string | null;
          wix_missing_since?: string | null;
          form_questions?: WixFormQuestion[];
          wix_series_id?: string | null;
          recurrence_status?: string | null;
          registration_type?: string;
          registration_status?: string | null;
          external_url?: string | null;
          rsvp_limit?: number | null;
          rsvp_waitlist?: boolean;
          rsvp_allows_guests?: boolean;
          booking_blockers?: { code: string; vendorMessage: string; parentMessage: string }[];
        };
        Update: Partial<Database['public']['Tables']['wix_events']['Insert']>;
        Relationships: [
          {
            foreignKeyName: 'wix_events_provider_id_fkey';
            columns: ['provider_id'];
            isOneToOne: false;
            referencedRelation: 'providers';
            referencedColumns: ['id'];
          },
        ];
      };
      event_ticket_types: {
        Row: {
          id: string;
          event_id: string;
          wix_ticket_definition_id: string;
          name: string;
          price_cents: number;
          currency: string;
          is_free: boolean;
          capacity_total: number | null;
          capacity_remaining: number | null;
          limit_per_checkout: number | null;
          sale_start_date: string | null;
          sale_end_date: string | null;
          sale_status: string;
          hidden: boolean;
          fee_type: string | null;
          fee_rate_percent: number | null;
          sold_out: boolean;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          event_id: string;
          wix_ticket_definition_id: string;
          name: string;
          price_cents?: number;
          currency?: string;
          is_free?: boolean;
          capacity_total?: number | null;
          capacity_remaining?: number | null;
          limit_per_checkout?: number | null;
          sale_start_date?: string | null;
          sale_end_date?: string | null;
          sale_status?: string;
          hidden?: boolean;
          fee_type?: string | null;
          fee_rate_percent?: number | null;
          sold_out?: boolean;
        };
        Update: Partial<Database['public']['Tables']['event_ticket_types']['Insert']>;
        Relationships: [
          {
            foreignKeyName: 'event_ticket_types_event_id_fkey';
            columns: ['event_id'];
            isOneToOne: false;
            referencedRelation: 'wix_events';
            referencedColumns: ['id'];
          },
        ];
      };
      event_rsvps: {
        Row: {
          id: string;
          user_id: string;
          child_id: string | null;
          event_id: string;
          status: 'yes' | 'waitlist' | 'cancelled';
          guest_count: number;
          guest_names: string[];
          wix_rsvp_id: string | null;
          medical_disclosure: string | null;
          policies_accepted: string[];
          info_response: string | null;
          form_response: Record<string, string | string[]>;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          user_id: string;
          child_id?: string | null;
          event_id: string;
          status?: 'yes' | 'waitlist' | 'cancelled';
          guest_count?: number;
          guest_names?: string[];
          wix_rsvp_id?: string | null;
          medical_disclosure?: string | null;
          policies_accepted?: string[];
          info_response?: string | null;
          form_response?: Record<string, string | string[]>;
        };
        Update: Partial<Database['public']['Tables']['event_rsvps']['Insert']>;
        Relationships: [
          {
            foreignKeyName: 'event_rsvps_event_id_fkey';
            columns: ['event_id'];
            isOneToOne: false;
            referencedRelation: 'wix_events';
            referencedColumns: ['id'];
          },
        ];
      };
      event_ticket_orders: {
        Row: {
          id: string;
          user_id: string;
          child_id: string | null;
          event_id: string;
          ticket_type_id: string;
          quantity: number;
          status: 'pending' | 'confirmed' | 'cancelled';
          payment_status: PaymentStatus;
          amount: number | null;
          stripe_payment_intent: string | null;
          wix_reservation_id: string | null;
          wix_order_number: string | null;
          medical_disclosure: string | null;
          policies_accepted: string[];
          info_response: string | null;
          form_response: Record<string, string | string[]>;
          selected_days: string[];
          party_size: number | null;
          fulfilment_error: string | null;
          fulfilment_attempts: number;
          fulfilment_last_attempt_at: string | null;
          tickets: { ticketNumber: string; checkInUrl: string | null }[];
          wix_order_status: string | null;
          wix_synced_at: string | null;
          refunded_at: string | null;
          stripe_refund_id: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          user_id: string;
          child_id?: string | null;
          event_id: string;
          ticket_type_id: string;
          quantity?: number;
          status?: 'pending' | 'confirmed' | 'cancelled';
          payment_status?: PaymentStatus;
          amount?: number | null;
          stripe_payment_intent?: string | null;
          wix_reservation_id?: string | null;
          wix_order_number?: string | null;
          medical_disclosure?: string | null;
          policies_accepted?: string[];
          info_response?: string | null;
          wix_order_status?: string | null;
          wix_synced_at?: string | null;
          tickets?: { ticketNumber: string; checkInUrl: string | null }[];
          form_response?: Record<string, string | string[]>;
          selected_days?: string[];
          party_size?: number | null;
        };
        Update: {
          status?: 'pending' | 'confirmed' | 'cancelled';
          payment_status?: PaymentStatus;
          amount?: number | null;
          stripe_payment_intent?: string | null;
          wix_reservation_id?: string | null;
          wix_order_number?: string | null;
          fulfilment_error?: string | null;
          fulfilment_attempts?: number;
          fulfilment_last_attempt_at?: string | null;
          tickets?: { ticketNumber: string; checkInUrl: string | null }[];
          wix_order_status?: string | null;
          wix_synced_at?: string | null;
          refunded_at?: string | null;
          stripe_refund_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: 'event_ticket_orders_user_id_fkey';
            columns: ['user_id'];
            isOneToOne: false;
            referencedRelation: 'parent_profiles';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'event_ticket_orders_event_id_fkey';
            columns: ['event_id'];
            isOneToOne: false;
            referencedRelation: 'wix_events';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'event_ticket_orders_ticket_type_id_fkey';
            columns: ['ticket_type_id'];
            isOneToOne: false;
            referencedRelation: 'event_ticket_types';
            referencedColumns: ['id'];
          },
        ];
      };
      // An admin's standing manager-level access to one vendor's portal (00251).
      // Server-written only; the admin can read their own rows.
      admin_vendor_access: {
        Row: { user_id: string; provider_id: string; granted_by: string | null; created_at: string; last_opened_at: string };
        Insert: { user_id: string; provider_id: string; granted_by?: string | null; created_at?: string; last_opened_at?: string };
        Update: { granted_by?: string | null; last_opened_at?: string };
        Relationships: [];
      };
      provider_members: {
        Row: {
          id: string;
          provider_id: string;
          user_id: string;
          role: ProviderRole;
          status: 'invited' | 'active' | 'disabled';
          invited_email: string | null;
          created_at: string;
        };
        Insert: {
          provider_id: string;
          user_id: string;
          role: ProviderRole;
          status?: 'invited' | 'active' | 'disabled';
          invited_email?: string | null;
        };
        Update: { role?: ProviderRole; status?: 'invited' | 'active' | 'disabled' };
        Relationships: [];
      };
      // One row per membership, holding a member's editable basic details
      // (00116). Kept off provider_members so a staff/manager can maintain
      // their own row without owner-only write access to the membership.
      provider_member_profiles: {
        Row: {
          provider_id: string;
          user_id: string;
          full_name: string | null;
          job_title: string | null;
          phone: string | null;
          updated_at: string;
        };
        Insert: {
          provider_id: string;
          user_id: string;
          full_name?: string | null;
          job_title?: string | null;
          phone?: string | null;
          updated_at?: string;
        };
        Update: {
          full_name?: string | null;
          job_title?: string | null;
          phone?: string | null;
          updated_at?: string;
        };
        Relationships: [];
      };
      provider_locations: {
        Row: {
          id: string;
          provider_id: string;
          name: string;
          address: string | null;
          postal_code: string | null;
          latitude: number | null;
          longitude: number | null;
          operating_hours: Json;
          is_primary: boolean;
          created_at: string;
          // Derived from postal_code / coordinates by provider_locations_region_trg.
          region: string | null;
          // Set when imported via Settings -> Locations "Fetch from Wix" (00066).
          wix_location_id: string | null;
          // Admin edited a Wix-linked venue's address on purpose; the Wix sync keeps it (00214).
          wix_address_locked: boolean;
        };
        Insert: {
          provider_id: string;
          name: string;
          address?: string | null;
          postal_code?: string | null;
          latitude?: number | null;
          longitude?: number | null;
          operating_hours?: Json;
          is_primary?: boolean;
          wix_location_id?: string | null;
          wix_address_locked?: boolean;
        };
        Update: Partial<Database['public']['Tables']['provider_locations']['Insert']>;
        Relationships: [];
      };
      attendance: {
        Row: {
          id: string;
          booking_id: string;
          session_id: string;
          status: 'present' | 'absent' | 'late';
          note: string | null;
          marked_by: string | null;
          marked_at: string;
        };
        Insert: {
          booking_id: string;
          session_id: string;
          status: 'present' | 'absent' | 'late';
          note?: string | null;
          marked_by?: string | null;
        };
        Update: { status?: 'present' | 'absent' | 'late'; note?: string | null };
        Relationships: [];
      };
      make_up_tokens: {
        Row: {
          id: string;
          provider_id: string;
          user_id: string | null;
          child_id: string | null;
          origin_booking_id: string | null;
          redeemed_booking_id: string | null;
          status: 'issued' | 'redeemed' | 'expired';
          issued_by: string | null;
          created_at: string;
          expires_at: string | null;
          auto_issued: boolean;
          // Make-up credit (00276): what the lot was issued for and what is left, in cents.
          amount_cents: number;
          balance_cents: number;
        };
        Insert: {
          id?: string;
          provider_id: string;
          user_id?: string | null;
          child_id?: string | null;
          origin_booking_id?: string | null;
          status?: 'issued' | 'redeemed' | 'expired';
          issued_by?: string | null;
          expires_at?: string | null;
          auto_issued?: boolean;
          // The database sets these from the booking (vendor portal) — only the server passes them.
          amount_cents?: number;
          balance_cents?: number;
        };
        Update: {
          status?: 'issued' | 'redeemed' | 'expired';
          redeemed_booking_id?: string | null;
        };
        Relationships: [];
      };
      subscriptions: {
        Row: {
          provider_id: string;
          plan: SubscriptionPlan;
          stripe_customer_id: string | null;
          stripe_subscription_id: string | null;
          status: 'active' | 'trialing' | 'past_due' | 'canceled' | 'incomplete';
          current_period_end: string | null;
          cancel_at_period_end: boolean;
          // Commercial terms — negotiable per vendor, see lib/commercials.ts.
          commission_rate: number;
          commission_flat_cents: number;
          fee_payer: FeePayer;
          commission_on_packages: boolean;
          /** Terms negotiated by hand — plan changes stop driving the rate. */
          custom_terms: boolean;
          updated_at: string;
        };
        Insert: { provider_id: string; plan?: SubscriptionPlan };
        Update: {
          plan?: SubscriptionPlan;
          stripe_customer_id?: string | null;
          stripe_subscription_id?: string | null;
          status?: 'active' | 'trialing' | 'past_due' | 'canceled' | 'incomplete';
          current_period_end?: string | null;
          cancel_at_period_end?: boolean;
          commission_rate?: number;
          commission_flat_cents?: number;
          fee_payer?: FeePayer;
          commission_on_packages?: boolean;
          custom_terms?: boolean;
        };
        Relationships: [];
      };
      provider_earnings: {
        Row: {
          id: string;
          provider_id: string;
          source: EarningSource;
          booking_id: string | null;
          package_purchase_id: string | null;
          monthly_invoice_id: string | null;
          currency: string;
          gross_cents: number;
          commission_cents: number;
          stripe_fee_cents: number | null;
          net_cents: number;
          commission_rate: number;
          commission_flat_cents: number;
          fee_payer: FeePayer;
          routed_to_connect: boolean;
          stripe_payment_intent: string | null;
          stripe_transfer_id: string | null;
          stripe_payout_id: string | null;
          paid_out_at: string | null;
          status: EarningStatus;
          created_at: string;
        };
        Insert: {
          provider_id: string;
          source: EarningSource;
          booking_id?: string | null;
          package_purchase_id?: string | null;
          monthly_invoice_id?: string | null;
          currency?: string;
          gross_cents: number;
          commission_cents?: number;
          stripe_fee_cents?: number | null;
          net_cents: number;
          commission_rate: number;
          commission_flat_cents?: number;
          fee_payer: FeePayer;
          routed_to_connect?: boolean;
          stripe_payment_intent?: string | null;
          stripe_transfer_id?: string | null;
          stripe_payout_id?: string | null;
          paid_out_at?: string | null;
          status?: EarningStatus;
        };
        Update: {
          stripe_fee_cents?: number | null;
          stripe_transfer_id?: string | null;
          stripe_payout_id?: string | null;
          paid_out_at?: string | null;
          status?: EarningStatus;
        };
        Relationships: [];
      };
      boost_purchases: {
        Row: {
          id: string;
          activity_id: string;
          days: number;
          stripe_payment_intent: string | null;
          created_at: string;
        };
        Insert: {
          activity_id: string;
          days: number;
          stripe_payment_intent?: string | null;
        };
        Update: never;
        Relationships: [];
      };
      wix_sync_locks: {
        Row: {
          provider_id: string;
          locked_at: string;
          locked_by: string | null;
        };
        Insert: {
          provider_id: string;
          locked_at?: string;
          locked_by?: string | null;
        };
        Update: {
          locked_at?: string;
          locked_by?: string | null;
        };
        Relationships: [];
      };
      customer_subscriptions: {
        Row: {
          user_id: string;
          plan: 'free' | 'plus';
          billing_interval: 'monthly' | 'annual' | null;
          stripe_customer_id: string | null;
          stripe_subscription_id: string | null;
          status: 'active' | 'trialing' | 'past_due' | 'canceled' | 'incomplete';
          current_period_end: string | null;
          cancel_at_period_end: boolean;
          updated_at: string;
        };
        Insert: {
          user_id: string;
          plan?: 'free' | 'plus';
          billing_interval?: 'monthly' | 'annual' | null;
          stripe_customer_id?: string | null;
          stripe_subscription_id?: string | null;
          status?: 'active' | 'trialing' | 'past_due' | 'canceled' | 'incomplete';
          current_period_end?: string | null;
          cancel_at_period_end?: boolean;
        };
        Update: {
          plan?: 'free' | 'plus';
          billing_interval?: 'monthly' | 'annual' | null;
          stripe_customer_id?: string | null;
          stripe_subscription_id?: string | null;
          status?: 'active' | 'trialing' | 'past_due' | 'canceled' | 'incomplete';
          current_period_end?: string | null;
          cancel_at_period_end?: boolean;
          updated_at?: string;
        };
        Relationships: [];
      };
      packages: {
        Row: {
          id: string;
          provider_id: string;
          activity_ids: string[] | null;
          name: string;
          credits: number;
          price_cents: number;
          active: boolean;
          created_at: string;
          validity_days: number | null;
          expiry_date: string | null;
          allowed_weekday: number | null;
          allowed_start_time: string | null;
          starts_at: string | null;
          best_value: boolean;
        };
        Insert: {
          provider_id: string;
          activity_ids?: string[] | null;
          name: string;
          credits: number;
          price_cents: number;
          active?: boolean;
          starts_at?: string | null;
          best_value?: boolean;
        };
        Update: { name?: string; credits?: number; price_cents?: number; active?: boolean; activity_ids?: string[] | null; validity_days?: number | null; expiry_date?: string | null; starts_at?: string | null; best_value?: boolean };
        Relationships: [];
      };
      package_purchases: {
        Row: {
          id: string;
          user_id: string;
          package_id: string;
          provider_id: string;
          credits_total: number;
          credits_remaining: number;
          status: 'active' | 'used' | 'expired';
          stripe_payment_intent: string | null;
          created_at: string;
          expires_at: string | null;
        };
        Insert: {
          user_id: string;
          package_id: string;
          provider_id: string;
          credits_total: number;
          credits_remaining: number;
          status?: 'active' | 'used' | 'expired';
          stripe_payment_intent?: string | null;
          expires_at?: string | null;
        };
        Update: { credits_remaining?: number; status?: 'active' | 'used' | 'expired' };
        Relationships: [];
      };
      listing_events: {
        Row: {
          id: number;
          provider_id: string | null;
          activity_id: string | null;
          type: 'profile_view' | 'listing_view' | 'booking_click';
          viewer_id: string | null;
          created_at: string;
        };
        Insert: {
          provider_id?: string | null;
          activity_id?: string | null;
          type: 'profile_view' | 'listing_view' | 'booking_click';
          viewer_id?: string | null;
        };
        Update: Record<string, never>;
        Relationships: [];
      };
      provider_invites: {
        Row: {
          id: string;
          provider_id: string;
          email: string;
          role: 'manager' | 'staff';
          accepted_at: string | null;
          created_at: string;
        };
        Insert: { provider_id: string; email: string; role: 'manager' | 'staff' };
        Update: { accepted_at?: string | null };
        Relationships: [];
      };
      /** "Claim Your Business" attempts — one row per verification run. */
      provider_claims: {
        Row: {
          id: string;
          provider_id: string;
          claimed_by: string | null;
          contact_email: string;
          contact_phone: string | null;
          uen: string | null;
          email_code_hash: string | null;
          phone_code_hash: string | null;
          email_verified_at: string | null;
          phone_verified_at: string | null;
          expires_at: string;
          attempts: number;
          status: 'pending' | 'verified' | 'approved' | 'rejected';
          created_at: string;
          updated_at: string;
        };
        Insert: {
          provider_id: string;
          contact_email: string;
          claimed_by?: string | null;
          contact_phone?: string | null;
          uen?: string | null;
          email_code_hash?: string | null;
          phone_code_hash?: string | null;
          expires_at?: string;
        };
        Update: {
          claimed_by?: string | null;
          email_code_hash?: string | null;
          phone_code_hash?: string | null;
          email_verified_at?: string | null;
          phone_verified_at?: string | null;
          attempts?: number;
          status?: 'pending' | 'verified' | 'approved' | 'rejected';
        };
        Relationships: [];
      };
      app_config: {
        Row: { key: string; value: string; updated_at: string };
        Insert: { key: string; value: string };
        Update: { value?: string };
        Relationships: [];
      };
      vendor_sync_runs: {
        Row: {
          id: string;
          trigger: 'cron' | 'manual';
          status: 'running' | 'success' | 'error';
          triggered_by: string | null;
          checked: number;
          wp_sites: number;
          prices_updated: number;
          results: Json;
          error: string | null;
          started_at: string;
          finished_at: string | null;
        };
        Insert: {
          trigger?: 'cron' | 'manual';
          status?: 'running' | 'success' | 'error';
          triggered_by?: string | null;
        };
        Update: {
          status?: 'running' | 'success' | 'error';
          checked?: number;
          wp_sites?: number;
          prices_updated?: number;
          results?: Json;
          error?: string | null;
          finished_at?: string | null;
        };
        Relationships: [];
      };
      wix_sync_runs: {
        Row: {
          id: string;
          trigger: 'cron' | 'manual';
          status: 'running' | 'success' | 'error';
          triggered_by: string | null;
          providers_checked: number;
          providers_failed: number;
          services_created: number;
          services_updated: number;
          events_created: number;
          events_updated: number;
          results: Json;
          error: string | null;
          started_at: string;
          finished_at: string | null;
        };
        Insert: {
          trigger?: 'cron' | 'manual';
          status?: 'running' | 'success' | 'error';
          triggered_by?: string | null;
        };
        Update: {
          status?: 'running' | 'success' | 'error';
          providers_checked?: number;
          providers_failed?: number;
          services_created?: number;
          services_updated?: number;
          events_created?: number;
          events_updated?: number;
          results?: Json;
          error?: string | null;
          finished_at?: string | null;
        };
        Relationships: [];
      };
      /** Contact-form submissions, stored so none are lost when email fails. */
      contact_messages: {
        Row: {
          id: string;
          name: string;
          email: string;
          subject: string | null;
          message: string;
          user_id: string | null;
          emailed: boolean;
          email_error: string | null;
          created_at: string;
        };
        Insert: {
          name: string;
          email: string;
          subject?: string | null;
          message: string;
          user_id?: string | null;
          emailed?: boolean;
          email_error?: string | null;
        };
        Update: {
          emailed?: boolean;
          email_error?: string | null;
        };
        Relationships: [];
      };
    };
    Views: { [_ in never]: never };
    Functions: {
      add_manual_booking_over_capacity: {
        Args: { p_session_id: string; p_name: string; p_contact: string | null; p_paid: boolean };
        Returns: { id: string; status: string; capacity_increased: boolean; waitlisted: number };
      };
      cancel_wix_session: {
        Args: { p_session_id: string };
        Returns: number;
      };
      my_booking_activities: {
        Args: { p_booking_ids: string[] };
        Returns: { booking_id: string; slug: string; title: string }[];
      };
      redeem_package_credit: {
        Args: { p_purchase_id: string; p_session_id: string; p_child_id?: string | null; p_policies?: string[]; p_wix_booking_id?: string | null; p_quantity?: number; p_medical?: string | null; p_info?: string | null; p_guest_names?: string[] };
        Returns: { status: string; waitlisted_count: number }[];
      };
      confirm_paid_booking_seats: {
        Args: { p_seat_ids: string[]; p_payment_intent?: string | null };
        Returns: { id: string; confirmed: boolean }[];
      };
      purchase_package_and_book: {
        Args: {
          p_user_id: string;
          p_package_id: string;
          p_stripe_payment_intent: string | null;
          p_activity_session_id?: string | null;
          p_child_id?: string | null;
          p_quantity?: number;
          p_policies?: string[];
          p_medical?: string | null;
          p_info?: string | null;
          p_guest_names?: string[];
        };
        Returns: { purchase_id: string; status: string; waitlisted_count: number; already_credited: boolean }[];
      };
      provider_overview: {
        Args: { p_provider: string };
        Returns: {
          active_listings: number;
          upcoming_bookings: number;
          pending_waitlist: number;
          profile_views_30d: number;
          revenue: number;
        }[];
      };
      provider_analytics: {
        Args: { p_provider: string; p_from?: string | null; p_to?: string | null };
        Returns: Json;
      };
      promote_waitlist_entry: {
        Args: { p_booking_id: string };
        Returns: undefined;
      };
      provider_session_roster: {
        Args: { p_session_id: string };
        Returns: {
          booking_id: string;
          status: BookingStatus;
          payment_status: PaymentStatus;
          child_name: string;
          child_age_months: number | null;
          has_medical: boolean;
          waitlist_position: number | null;
          attendance_status: 'present' | 'absent' | 'late' | null;
        }[];
      };
      respond_to_review: {
        Args: { p_review_id: string; p_response: string };
        Returns: undefined;
      };
      child_age_months: {
        Args: { dob: string };
        Returns: number;
      };
      child_journey_stats: {
        Args: { p_child_id: string };
        Returns: {
          classes_attended: number;
          venues_explored: number;
          hours_of_learning: number;
        }[];
      };
      compute_recommendations_for_child: {
        Args: { p_child_id: string };
        Returns: undefined;
      };
      compute_recommendations_for_parent: {
        Args: { p_parent_id: string };
        Returns: undefined;
      };
      distance_km: {
        Args: { lat1: number; lng1: number; lat2: number; lng2: number };
        Returns: number;
      };
      search_activities: {
        Args: {
          p_query?: string | null;
          p_category_slug?: string | null;
          p_age_months?: number | null;
          p_date?: string | null;
          p_lat?: number | null;
          p_lng?: number | null;
          p_radius_km?: number | null;
          p_sort?: SortOption;
          p_limit?: number;
          p_offset?: number;
        };
        Returns: ActivitySearchResult[];
      };
    };
    Enums: { [_ in never]: never };
    CompositeTypes: { [_ in never]: never };
  };
}

// ---------- Domain aliases used across the app ----------

export type ParentProfile = Database['public']['Tables']['parent_profiles']['Row'];
export type UserPreferences = Database['public']['Tables']['user_preferences']['Row'];
export type Child = Database['public']['Tables']['children']['Row'];
export type ActivityCategory = Database['public']['Tables']['activity_categories']['Row'];
export type Activity = Database['public']['Tables']['activities']['Row'];
export type ActivitySession = Database['public']['Tables']['activity_sessions']['Row'];
export type Favorite = Database['public']['Tables']['favorites']['Row'];
export type Review = Database['public']['Tables']['reviews']['Row'];
export type UserRecommendation = Database['public']['Tables']['user_recommendations']['Row'];
export type AppNotification = Database['public']['Tables']['notifications']['Row'];
export type StreamUser = Database['public']['Tables']['stream_users']['Row'];
export type Booking = Database['public']['Tables']['bookings']['Row'];
export type Provider = Database['public']['Tables']['providers']['Row'];
export type ProviderMember = Database['public']['Tables']['provider_members']['Row'];
export type ProviderLocation = Database['public']['Tables']['provider_locations']['Row'];
export type Attendance = Database['public']['Tables']['attendance']['Row'];
export type MakeUpToken = Database['public']['Tables']['make_up_tokens']['Row'];
export type Subscription = Database['public']['Tables']['subscriptions']['Row'];
export type ListingEvent = Database['public']['Tables']['listing_events']['Row'];
export type VendorSyncRun = Database['public']['Tables']['vendor_sync_runs']['Row'];

/** Returned by the provider_overview RPC (vendor dashboard KPIs). */
export interface ProviderOverview {
  active_listings: number;
  upcoming_bookings: number;
  pending_waitlist: number;
  profile_views_30d: number;
  revenue: number;
}

/** Card-shaped row returned by the search_activities RPC (explore page). */
export interface ActivitySearchResult {
  id: string;
  slug: string;
  title: string;
  category_slug: string;
  category_name: string;
  age_min_months: number;
  age_max_months: number;
  price: number | null;
  image_urls: string[];
  latitude: number | null;
  longitude: number | null;
  rating_avg: number;
  rating_count: number;
  popularity: number;
  next_session_at: string | null;
  dist_km: number | null;
  boosted: boolean;
  image_source?: 'profile' | 'custom' | null;
  cover_image_url?: string | null;
  provider_logo_url?: string | null;
  provider_cover_image_url?: string | null;
  provider_gallery_urls?: string[] | null;
}

/** Returned by the child_journey_stats RPC (dashboard "Journey" card). */
export interface JourneyStats {
  classes_attended: number;
  venues_explored: number;
  hours_of_learning: number;
}

/** Recommendation joined with its activity for dashboard/matches pages. */
export type RecommendationWithActivity = UserRecommendation & {
  activities: Activity | null;
};

/** Format an age range in months for display, e.g. "6 months – 3 years". */
export function formatAgeRange(minMonths: number, maxMonths: number): string {
  const fmt = (m: number) =>
    m < 24 ? `${m} months` : `${Math.round((m / 12) * 10) / 10} years`;
  return `${fmt(minMonths)} – ${fmt(maxMonths)}`;
}

/** Age like "2y 3m" from an ISO date of birth. */
export function formatChildAge(dateOfBirth: string): string {
  const dob = new Date(dateOfBirth);
  const now = new Date();
  let months =
    (now.getFullYear() - dob.getFullYear()) * 12 + (now.getMonth() - dob.getMonth());
  if (now.getDate() < dob.getDate()) months -= 1;
  months = Math.max(0, months);
  return `${Math.floor(months / 12)}y ${months % 12}m`;
}
