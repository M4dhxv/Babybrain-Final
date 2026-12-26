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
export type PaymentStatus = 'none' | 'paid' | 'refunded';
export type ProviderRole = 'owner' | 'manager' | 'staff';
export type ProviderStatus = 'draft' | 'pending' | 'active' | 'suspended';
/** Who absorbs Stripe's processing fee on a booking. */
export type FeePayer = 'platform' | 'vendor';
export type SubscriptionPlan = 'free' | 'growth' | 'pro' | 'premium';
export type VendorCategory =
  | 'baby-toddler-classes' | 'playspaces' | 'camps-holiday'
  | 'community-events' | 'mum-bub-exercise' | 'other';
export type EmailStatus = 'pending' | 'sent' | 'skipped' | 'failed';
export type SortOption = 'popular' | 'rating' | 'distance';

/** Singapore areas the parent app filters by and prints on listing cards. */
export type SgRegion = 'central' | 'east' | 'north-east' | 'north' | 'west' | 'sentosa';

export const REGION_LABELS: Record<SgRegion, string> = {
  central: 'Central',
  east: 'East',
  'north-east': 'North-East',
  north: 'North',
  west: 'West',
  sentosa: 'Sentosa',
};

export const regionLabel = (r: string | null | undefined) =>
  (r && REGION_LABELS[r as SgRegion]) || '';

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
        };
        Update: {
          full_name?: string;
          phone?: string | null;
          postal_code?: string | null;
          latitude?: number | null;
          longitude?: number | null;
          onboarding_completed_at?: string | null;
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
          secondary_category_id: number | null;
          tags: string[];
          provider_name: string;
          age_min_months: number;
          age_max_months: number;
          price: number | null;
          address: string | null;
          postal_code: string | null;
          // Derived from the postal code by the DB. Parent cards lead with the
          // area ("East") rather than the street, so the listing preview needs
          // it to show what a family actually sees.
          region: SgRegion | null;
          latitude: number | null;
          longitude: number | null;
          image_urls: string[];
          /** Where the parent-facing photos come from — this activity's own
           *  image_urls ('custom'), or the provider's profile media
           *  (default 'profile'). */
          image_source: 'profile' | 'custom';
          cover_image_url: string | null;
          is_published: boolean;
          rating_avg: number;
          rating_count: number;
          popularity: number;
          provider_id: string | null;
          location_id: string | null;
          // 00175 — a private session at the customer's own home rather
          // than a fixed venue; matches every Explore region filter.
          is_custom_location: boolean;
          // Optional vendor-written label shown to parents instead of the
          // generic "Custom" when is_custom_location is set.
          custom_location_label: string | null;
          default_capacity: number | null;
          vendor_category: VendorCategory | null;
          requires_medical_disclosure: boolean;
          archived_at: string | null;
          boosted_until: string | null;
          external_booking_url: string | null;
          bookings_paused: boolean;
          allow_cancellation: boolean;
          allow_rescheduling: boolean;
          cancellation_cutoff_hours: number;
          // 00099 — 'refund' reinstates the credit / issues a make-up token on
          // cancel; 'none' is "non-refundable if cancelled".
          cancellation_refund_mode: 'refund' | 'none';
          booking_cutoff_minutes: number;
          info_request_enabled: boolean;
          // 00273: companion mode and additional people; absent until that migration is applied.
          companion_enabled?: boolean;
          companion_count?: number;
          companion_type?: 'adult' | 'child';
          allow_additional_people?: boolean;
          // 00298: trials of an ordinary date; absent until that migration is applied.
          offer_trial?: boolean;
          trial_price_cents?: number;
          trial_limit?: number;
          info_request_prompt: string | null;
          // 00252: optional second question; absent until that migration is applied.
          info_request_prompt_2?: string | null;
          // 00266: optional limits on tickets per booking; absent until that migration is applied.
          min_tickets_per_booking?: number | null;
          max_tickets_per_booking?: number | null;
          // 00258: weekday prices; absent until that migration is applied.
          day_prices?: Record<string, number> | null;
          what_to_bring: string | null;
          confirmation_message: string | null;
          reschedule_cutoff_hours: number;
          wix_service_id: string | null;
          wix_resource_id: string | null;
          wix_service_type: string | null;
          // The local wix_events.id a mirrored Wix Event points at (00070).
          // Null for a Wix Bookings service and for a native activity.
          wix_event_id: string | null;
          wix_locked_fields: string[];
          wix_price: number | null;
          wix_removed_at: string | null;
          wix_missing_since: string | null;
          wix_form_extra_fields: string[];
          // Why this Wix event can't take a booking right now (what to change in Wix); empty = bookable.
          wix_event_blockers: { code: string; vendorMessage: string; parentMessage: string }[];
          // Recurring Wix series: one activity, a session per date (00221); registration kind picks the booking flow.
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
          secondary_category_id?: number | null;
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
          bookings_paused?: boolean;
          allow_cancellation?: boolean;
          allow_rescheduling?: boolean;
          cancellation_cutoff_hours?: number;
          cancellation_refund_mode?: 'refund' | 'none';
          booking_cutoff_minutes?: number;
          info_request_enabled?: boolean;
          companion_enabled?: boolean;
          companion_count?: number;
          companion_type?: 'adult' | 'child';
          allow_additional_people?: boolean;
          // 00298: trials of an ordinary date; absent until that migration is applied.
          offer_trial?: boolean;
          trial_price_cents?: number;
          trial_limit?: number;
          info_request_prompt?: string | null;
          info_request_prompt_2?: string | null;
          min_tickets_per_booking?: number | null;
          max_tickets_per_booking?: number | null;
          // 00258: weekday prices; absent until that migration is applied.
          day_prices?: Record<string, number> | null;
          what_to_bring?: string | null;
          confirmation_message?: string | null;
          reschedule_cutoff_hours?: number;
          wix_service_id?: string | null;
          wix_resource_id?: string | null;
          wix_service_type?: string | null;
          wix_form_extra_fields?: string[];
          wix_event_blockers?: { code: string; vendorMessage: string; parentMessage: string }[];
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
          bookings_paused: boolean;
          teacher_name: string | null;
          price: number | null;
          studio: string | null;
          wix_slot_key: string | null;
          wix_remaining_capacity: number | null;
          created_at: string;
          allow_cancellation: boolean | null;
          cancellation_cutoff_hours: number | null;
          cancellation_refund_mode: 'refund' | 'none' | null;
          allow_rescheduling: boolean | null;
          reschedule_cutoff_hours: number | null;
          booking_cutoff_minutes: number | null;
          is_trial: boolean;
        };
        Insert: {
          id?: string;
          activity_id: string;
          starts_at: string;
          ends_at: string;
          capacity?: number | null;
          location_id?: string | null;
          status?: 'scheduled' | 'cancelled';
          bookings_paused?: boolean;
          teacher_name?: string | null;
          price?: number | null;
          studio?: string | null;
          wix_slot_key?: string | null;
          wix_remaining_capacity?: number | null;
          allow_cancellation?: boolean | null;
          cancellation_cutoff_hours?: number | null;
          cancellation_refund_mode?: 'refund' | 'none' | null;
          allow_rescheduling?: boolean | null;
          reschedule_cutoff_hours?: number | null;
          booking_cutoff_minutes?: number | null;
          is_trial?: boolean;
        };
        Update: {
          starts_at?: string;
          ends_at?: string;
          capacity?: number | null;
          location_id?: string | null;
          status?: 'scheduled' | 'cancelled';
          bookings_paused?: boolean;
          teacher_name?: string | null;
          price?: number | null;
          studio?: string | null;
          wix_slot_key?: string | null;
          wix_remaining_capacity?: number | null;
          allow_cancellation?: boolean | null;
          cancellation_cutoff_hours?: number | null;
          cancellation_refund_mode?: 'refund' | 'none' | null;
          allow_rescheduling?: boolean | null;
          reschedule_cutoff_hours?: number | null;
          booking_cutoff_minutes?: number | null;
          is_trial?: boolean;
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
          provider_response: string | null;
          provider_responded_at: string | null;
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
        Update: { read_at?: string | null; email_status?: EmailStatus };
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
          user_id: string | null;
          child_id: string | null;
          session_id: string;
          provider_id: string | null;
          status: BookingStatus;
          waitlist_position: number | null;
          medical_disclosure: string | null;
          info_response: string | null;
          payment_status: PaymentStatus;
          amount: number | null;
          stripe_payment_intent: string | null;
          reminded_at: string | null;
          followed_up_at: string | null;
          guest_name: string | null;
          guest_contact: string | null;
          /** Groups the seat rows of one multi-child booking (00084). */
          booking_group_id: string | null;
          wix_booking_id: string | null;
          /** 00099 — the refund decision recorded when this booking was
           *  cancelled: 'refund' = credit/token returned, 'none' = withheld.
           *  Null until cancelled, or for a legacy status-only cancel. */
          cancel_refund_mode: 'refund' | 'none' | null;
          cancel_reason: string | null;
          cancelled_by: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          user_id?: string | null;
          child_id?: string | null;
          session_id: string;
          medical_disclosure?: string | null;
          info_response?: string | null;
          guest_name?: string | null;
          guest_contact?: string | null;
          payment_status?: PaymentStatus;
          wix_booking_id?: string | null;
          // provider_id / status / waitlist_position set by trigger
        };
        Update: {
          status?: BookingStatus;
          payment_status?: PaymentStatus;
          amount?: number | null;
          stripe_payment_intent?: string | null;
          /* A manual (guest) booking is the vendor's own record of something
             arranged offline, so a manager can correct the name and contact
             after the fact — the "managers update bookings" policy has always
             allowed it, this type just never described it. */
          guest_name?: string | null;
          guest_contact?: string | null;
          /* Set together by the vendor's per-booking cancel (BookingsPage). */
          cancel_refund_mode?: 'refund' | 'none' | null;
          cancel_reason?: string | null;
          cancelled_by?: string | null;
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
          wix_site_id?: string | null;
          vendor_terms_accepted_at?: string | null;
          booking_messaging_terms_accepted_at?: string | null;
          marketing_consent_at?: string | null;
          medical_disclosure_mode?: 'off' | 'all' | 'some';
          medical_disclosure_activity_ids?: string[];
        };
        Update: Partial<Database['public']['Tables']['providers']['Insert']> & {
          is_claimed?: boolean;
          verification_status?: 'unverified' | 'pending' | 'verified';
          stripe_account_id?: string | null;
          payouts_enabled?: boolean;
          allow_manual_payouts?: boolean;
        };
        Relationships: [];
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
      // Basic per-member details shown in Settings -> Team (00116). One row per
      // membership. Email and role live on provider_members / auth and are not
      // editable here.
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
        Update: Partial<Database['public']['Tables']['provider_member_profiles']['Insert']>;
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
          // Set when imported via Settings -> Locations "Fetch from Wix" (00066).
          wix_location_id: string | null;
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
          marked_at?: string;
        };
        Update: { status?: 'present' | 'absent' | 'late'; note?: string | null; marked_by?: string | null; marked_at?: string };
        Relationships: [];
      };
      provider_policies: {
        Row: {
          id: string; provider_id: string; activity_ids: string[] | null; title: string;
          body: string; document_url: string | null; required: boolean; active: boolean;
          sort_order: number; created_at: string; updated_at: string;
        };
        Insert: {
          provider_id: string; activity_ids?: string[] | null; title: string; body?: string;
          document_url?: string | null; required?: boolean; active?: boolean; sort_order?: number;
        };
        Update: {
          activity_ids?: string[] | null; title?: string; body?: string; document_url?: string | null;
          required?: boolean; active?: boolean; sort_order?: number;
        };
        Relationships: [];
      };
      booking_policy_acceptances: {
        Row: {
          id: string; booking_id: string; policy_id: string; user_id: string | null;
          policy_title: string; accepted_at: string;
        };
        Insert: never;
        Update: never;
        Relationships: [];
      };
      packages: {
        Row: { id: string; provider_id: string; activity_ids: string[] | null; name: string; credits: number; price_cents: number; active: boolean; created_at: string; validity_days: number | null; expiry_date: string | null; allowed_weekday: number | null; allowed_start_time: string | null; starts_at: string | null; available_until: string | null; best_value: boolean };
        Insert: { provider_id: string; activity_ids?: string[] | null; name: string; credits: number; price_cents: number; active?: boolean; validity_days?: number | null; expiry_date?: string | null; allowed_weekday?: number | null; allowed_start_time?: string | null; starts_at?: string | null; available_until?: string | null; best_value?: boolean };
        Update: { name?: string; credits?: number; price_cents?: number; active?: boolean; activity_ids?: string[] | null; validity_days?: number | null; expiry_date?: string | null; allowed_weekday?: number | null; allowed_start_time?: string | null; starts_at?: string | null; available_until?: string | null; best_value?: boolean };
        Relationships: [];
      };
      child_skill_levels: {
        Row: { id: string; child_id: string; activity_id: string; level: 'beginner' | 'intermediate' | 'advanced'; notes: string | null; set_by: string | null; updated_at: string };
        Insert: { child_id: string; activity_id: string; level: 'beginner' | 'intermediate' | 'advanced'; notes?: string | null; set_by?: string | null };
        Update: { level?: 'beginner' | 'intermediate' | 'advanced'; notes?: string | null; set_by?: string | null };
        Relationships: [];
      };
      package_purchases: {
        Row: { id: string; user_id: string; package_id: string; provider_id: string; credits_total: number; credits_remaining: number; status: 'active' | 'used' | 'expired'; stripe_payment_intent: string | null; created_at: string; expires_at: string | null };
        Insert: { user_id: string; package_id: string; provider_id: string; credits_total: number; credits_remaining: number };
        Update: { credits_remaining?: number; status?: 'active' | 'used' | 'expired' };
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
          provider_id: string;
          user_id?: string | null;
          child_id?: string | null;
          origin_booking_id?: string | null;
          status?: 'issued' | 'redeemed' | 'expired';
          issued_by?: string | null;
          expires_at?: string | null;
          auto_issued?: boolean;
        };
        Update: {
          status?: 'issued' | 'redeemed' | 'expired';
          redeemed_booking_id?: string | null;
          expires_at?: string | null;
          auto_issued?: boolean;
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
          commission_rate: number;
          commission_flat_cents: number;
          fee_payer: FeePayer;
          commission_on_packages: boolean;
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
        };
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
      app_config: {
        Row: { key: string; value: string; updated_at: string };
        Insert: { key: string; value: string };
        Update: { value?: string };
        Relationships: [];
      };
    };
    Views: { [_ in never]: never };
    Functions: {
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
      vendor_cancel_session: {
        Args: { p_session_id: string };
        Returns: number;
      };
      provider_set_purchase_expiry: {
        Args: { p_purchase: string; p_expires_at: string | null };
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
          child_id: string | null;
          skill_level: 'beginner' | 'intermediate' | 'advanced' | null;
          is_manual: boolean;
          user_id: string | null;
          /** Falls back to this when there's no child on the booking. */
          parent_name: string | null;
          medical_disclosure: string | null;
          info_response: string | null;
          /** How many of the provider's waivers this parent ticked. */
          policies_accepted: number;
          /** How the booking was settled (00085/00086). */
          paid_via: 'credit' | 'token' | 'cash' | 'refunded' | 'free' | 'none' | null;
          /** A "Pay now" invite has already been sent to this waitlisted family (00101/00106). */
          waitlist_pay_invited: boolean;
          /** For a companion seat of a multi-child party (00084/00109), the name on the seat carrying the real child. */
          group_primary_name: string | null;
          /** The real Wix reservation this row was made against, if any (00140). */
          wix_booking_id: string | null;
        }[];
      };
      provider_bookings_table: {
        Args: { p_provider: string; p_from: string; p_limit?: number };
        Returns: {
          group_key: string;
          session_id: string;
          starts_at: string;
          activity_id: string;
          activity_title: string;
          wix_service_type: string | null;
          location: string | null;
          user_id: string | null;
          parent_name: string | null;
          parent_contact: string | null;
          is_manual: boolean;
          booked_at: string;
          /** One entry per seat of the booking group (00216). */
          children: {
            booking_id: string;
            name: string;
            age_months: number | null;
            status: BookingStatus;
            waitlist_position: number | null;
            child_id: string | null;
            has_medical: boolean;
            medical_disclosure: string | null;
            info_response: string | null;
            policies_accepted: number;
            attendance_status: 'present' | 'absent' | 'late' | null;
            paid_via: 'credit' | 'token' | 'cash' | 'refunded' | 'free' | 'none' | null;
          }[];
        }[];
      };
      provider_trial_conversion: {
        Args: { p_provider: string; p_days?: number };
        Returns: {
          trials: number;
          converted: number;
          conversion_rate: number | null;
          median_days_to_convert: number | null;
        }[];
      };
      provider_recent_bookings: {
        Args: { p_provider: string; p_limit?: number };
        Returns: {
          booking_id: string;
          child_name: string;
          activity_title: string;
          starts_at: string;
          status: BookingStatus;
          created_at: string;
          is_repeat: boolean;
          package_name: string | null;
        }[];
      };
      provider_notification_feed: {
        Args: { p_provider: string; p_limit?: number; p_waitlist_left?: boolean; p_compensation?: boolean };
        Returns: {
          kind: 'booking' | 'waitlist' | 'waitlist_left' | 'cancellation' | 'review' | 'token_issued' | 'credit_returned';
          event_at: string;
          actor_name: string;
          activity_title: string | null;
          detail: string | null;
          booking_id: string | null;
          session_id: string | null;
          activity_id: string | null;
          review_id: string | null;
          token_id: string | null;
        }[];
      };
      provider_notification_unread_count: {
        Args: { p_provider: string };
        Returns: number;
      };
      mark_provider_notifications_seen: {
        Args: { p_provider: string };
        Returns: undefined;
      };
      provider_package_purchases: {
        Args: { p_provider: string };
        Returns: {
          purchase_id: string;
          package_name: string;
          buyer_name: string;
          credits_total: number;
          credits_remaining: number;
          status: 'active' | 'used' | 'expired';
          created_at: string;
          expires_at: string | null;
          auto_issued: boolean;
        }[];
      };
      provider_booking_outcomes: {
        Args: { p_provider: string; p_booking_ids: string[] };
        Returns: { booking_id: string; outcome: 'token' | 'token_returned' | 'credit' | 'refunded' | 'none' }[];
      };
      provider_make_up_tokens: {
        Args: { p_provider: string; p_include_auto?: boolean };
        Returns: {
          token_id: string;
          child_name: string;
          parent_name: string;
          origin_activity_title: string | null;
          origin_session_at: string | null;
          status: 'issued' | 'redeemed' | 'expired';
          created_at: string;
          expires_at: string | null;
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
      /** Unclaimed venues shown on the Claim Your Business search. */
      search_claimable_providers: {
        Args: { p_query: string | null; p_limit?: number };
        Returns: {
          id: string;
          business_name: string;
          address: string | null;
          postal_code: string | null;
          region: string | null;
          vendor_category: string | null;
          logo_url: string | null;
          activity_count: number;
        }[];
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
export type ProviderMemberProfile = Database['public']['Tables']['provider_member_profiles']['Row'];
export type ProviderLocation = Database['public']['Tables']['provider_locations']['Row'];
/** A vendor's own consent / waiver / disclosure, accepted by parents at booking. */
export type ProviderPolicy = Database['public']['Tables']['provider_policies']['Row'];
export type Attendance = Database['public']['Tables']['attendance']['Row'];
export type MakeUpToken = Database['public']['Tables']['make_up_tokens']['Row'];
export type Subscription = Database['public']['Tables']['subscriptions']['Row'];
export type ListingEvent = Database['public']['Tables']['listing_events']['Row'];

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
