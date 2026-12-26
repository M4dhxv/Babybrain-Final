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
export type SubscriptionPlan = 'free' | 'growth';
export type VendorCategory =
  | 'baby-toddler-classes' | 'playspaces' | 'camps-holiday'
  | 'community-events' | 'mum-bub-exercise' | 'other';
export type EmailStatus = 'pending' | 'sent' | 'skipped' | 'failed';
export type SortOption = 'popular' | 'rating' | 'distance' | 'soonest' | 'price_asc' | 'price_desc';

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
          avatar_seed: string | null;
          terms_accepted_at: string | null;
          marketing_consent_at: string | null;
          terms_version: string | null;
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
          avatar_seed?: string | null;
          terms_accepted_at?: string | null;
          marketing_consent_at?: string | null;
          terms_version?: string | null;
        };
              Relationships: [];
      };
      user_preferences: {
        Row: {
          user_id: string;
          preferred_days: PreferredDay[];
          preferred_times: PreferredTime[];
          preferred_regions: string[];
          budget_min: number | null;
          budget_max: number | null;
          interests: string[];
          updated_at: string;
        };
        Insert: {
          user_id: string;
          preferred_days?: PreferredDay[];
          preferred_times?: PreferredTime[];
          preferred_regions?: string[];
          budget_min?: number | null;
          budget_max?: number | null;
          interests?: string[];
        };
        Update: {
          preferred_days?: PreferredDay[];
          preferred_times?: PreferredTime[];
          preferred_regions?: string[];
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
          /** Chosen avatar, added by migration 00034. */
          avatar_seed: string | null;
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
          avatar_seed?: string | null;
        };
        Update: {
          name?: string;
          date_of_birth?: string;
          gender?: Gender;
          interests?: string[];
          notes?: string | null;
          avatar_seed?: string | null;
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
          /** Derived from the postal sector by migration 00032. */
          region: SgRegion | null;
          image_urls: string[];
          /** Where the parent-facing photos come from — this activity's own
           *  image_urls ('custom'), or the provider's profile media
           *  (default 'profile'). See activityMedia.ts. */
          image_source: string;
          cover_image_url: string | null;
          is_published: boolean;
          rating_avg: number;
          rating_count: number;
          popularity: number;
          provider_id: string | null;
          location_id: string | null;
          // 00175/00176 — a private session at the customer's own home
          // rather than a fixed venue; see useActivityDetail's Location row.
          is_custom_location: boolean;
          custom_location_label: string | null;
          vendor_category: VendorCategory | null;
          requires_medical_disclosure: boolean;
          archived_at: string | null;
          boosted_until: string | null;
          external_booking_url: string | null;
          bookings_paused: boolean;
          allow_cancellation: boolean;
          allow_rescheduling: boolean;
          cancellation_cutoff_hours: number;
          // 00099 — 'none' means "payment is non-refundable if cancelled";
          // 'refund' (default) reinstates the credit / issues a make-up token.
          cancellation_refund_mode: 'refund' | 'none';
          booking_cutoff_minutes: number;
          info_request_enabled: boolean;
          // 00273: companion mode and additional people; absent until that migration is applied.
          companion_enabled?: boolean;
          companion_count?: number;
          companion_type?: 'adult' | 'child';
          allow_additional_people?: boolean;
          // 00298: the activity offers trials; absent until that migration is applied.
          offer_trial?: boolean;
          trial_price_cents?: number;
          trial_limit?: number;
          info_request_prompt: string | null;
          // 00252: optional second question; absent until that migration is applied.
          info_request_prompt_2?: string | null;
          // 00266: optional limits on tickets per booking; absent until that migration is applied.
          min_tickets_per_booking?: number | null;
          /** Parents enrol once and are invoiced monthly in arrears (00268). */
          monthly_billing_enabled?: boolean;
          max_tickets_per_booking?: number | null;
          what_to_bring: string | null;
          // 00258: weekday prices; absent until that migration is applied.
          day_prices?: Record<string, number> | null;
          confirmation_message: string | null;
          reschedule_cutoff_hours: number;
          wix_service_id: string | null;
          wix_resource_id: string | null;
          wix_service_type: string | null;
          wix_event_id: string | null;
          // Why this Wix event can't take a booking right now; empty = bookable.
          wix_event_blockers: { code: string; vendorMessage: string; parentMessage: string }[];
          // Recurring series: one activity, a session per date (00221).
          wix_series_id: string | null;
          // TICKETING | RSVP | EXTERNAL | NONE — picks the booking flow.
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
          is_published?: boolean;
          provider_id?: string | null;
          location_id?: string | null;
          is_custom_location?: boolean;
          custom_location_label?: string | null;
          vendor_category?: VendorCategory | null;
          requires_medical_disclosure?: boolean;
          wix_service_id?: string | null;
          wix_resource_id?: string | null;
          wix_service_type?: string | null;
        };
        Update: Partial<Database['public']['Tables']['activities']['Insert']> & {
          archived_at?: string | null;
          boosted_until?: string | null;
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
          price: number | null;
          status: 'scheduled' | 'cancelled';
          bookings_paused: boolean;
          teacher_name: string | null;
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
          wix_event_id: string | null;
          wix_day: string | null;
          /** The vendor marked it as a trial session (00292). Absent before that migration. */
          is_trial?: boolean;
        };
        Insert: {
          id?: string;
          activity_id: string;
          starts_at: string;
          ends_at: string;
          capacity?: number | null;
          location_id?: string | null;
          price?: number | null;
          status?: 'scheduled' | 'cancelled';
          bookings_paused?: boolean;
          teacher_name?: string | null;
          studio?: string | null;
          wix_slot_key?: string | null;
          wix_remaining_capacity?: number | null;
          allow_cancellation?: boolean | null;
          cancellation_cutoff_hours?: number | null;
          cancellation_refund_mode?: 'refund' | 'none' | null;
          allow_rescheduling?: boolean | null;
          reschedule_cutoff_hours?: number | null;
          booking_cutoff_minutes?: number | null;
        };
        Update: {
          starts_at?: string;
          ends_at?: string;
          capacity?: number | null;
          location_id?: string | null;
          price?: number | null;
          status?: 'scheduled' | 'cancelled';
          bookings_paused?: boolean;
          teacher_name?: string | null;
          studio?: string | null;
          wix_slot_key?: string | null;
          wix_remaining_capacity?: number | null;
          allow_cancellation?: boolean | null;
          cancellation_cutoff_hours?: number | null;
          cancellation_refund_mode?: 'refund' | 'none' | null;
          allow_rescheduling?: boolean | null;
          reschedule_cutoff_hours?: number | null;
          booking_cutoff_minutes?: number | null;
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
      favorite_children: {
        Row: { user_id: string; activity_id: string; child_id: string; created_at: string };
        Insert: { user_id: string; activity_id: string; child_id: string };
        Update: Record<string, never>;
        Relationships: [
          {
            foreignKeyName: 'favorite_children_child_id_fkey';
            columns: ['child_id'];
            isOneToOne: false;
            referencedRelation: 'children';
            referencedColumns: ['id'];
          },
        ];
      };
      favorite_providers: {
        Row: { user_id: string; provider_id: string; created_at: string };
        Insert: { user_id: string; provider_id: string };
        Update: Record<string, never>;
        Relationships: [
          {
            foreignKeyName: 'favorite_providers_provider_id_fkey';
            columns: ['provider_id'];
            isOneToOne: false;
            referencedRelation: 'providers';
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
      // 00253: a parent's own rating of BabyBrain itself (RLS: own row only).
      platform_feedback: {
        Row: {
          id: string;
          user_id: string;
          rating: number;
          comment: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          rating: number;
          comment?: string | null;
          updated_at?: string;
        };
        Update: { rating?: number; comment?: string | null; updated_at?: string };
        Relationships: [];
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
          // The questions a parent is asked, why this date can't take a booking, and its kind (00221).
          form_questions: { name: string; label: string; mandatory: boolean; controlType?: string; inputType?: string; options?: string[]; multi?: boolean }[];
          booking_blockers: { code: string; vendorMessage: string; parentMessage: string }[];
          registration_type: string;
          registration_status: string | null;
          external_url: string | null;
          rsvp_limit: number | null;
          rsvp_waitlist: boolean;
          rsvp_allows_guests: boolean;
          created_at: string;
          updated_at: string;
        };
        Insert: { provider_id: string; wix_event_id: string; title: string; start_date: string; end_date: string };
        Update: Record<string, never>;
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
        Insert: { event_id: string; wix_ticket_definition_id: string; name: string };
        Update: Record<string, never>;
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
          created_at: string;
          updated_at: string;
        };
        Insert: { user_id: string; event_id: string; ticket_type_id: string };
        Update: Record<string, never>;
        Relationships: [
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
      bookings: {
        Row: {
          id: string;
          user_id: string;
          child_id: string | null;
          /** Manual/guest or a multi-child booking's extra seat (00026/00084). */
          guest_name: string | null;
          /** Groups the seat rows of one multi-child booking (00084). */
          booking_group_id: string | null;
          session_id: string;
          provider_id: string | null;
          status: BookingStatus;
          waitlist_position: number | null;
          medical_disclosure: string | null;
          info_response: string | null;
          package_purchase_id: string | null;
          /** provider_policies ids the parent ticked at booking time. */
          policies_accepted: string[];
          payment_status: PaymentStatus;
          amount: number | null;
          stripe_payment_intent: string | null;
          reminded_at: string | null;
          followed_up_at: string | null;
          wix_booking_id: string | null;
          wix_ticket_type_id: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          user_id: string;
          child_id?: string | null;
          guest_name?: string | null;
          booking_group_id?: string | null;
          session_id: string;
          medical_disclosure?: string | null;
          info_response?: string | null;
          policies_accepted?: string[];
          wix_booking_id?: string | null;
          wix_ticket_type_id?: string | null;
          // provider_id / status / waitlist_position set by trigger
        };
        Update: {
          status?: BookingStatus;
          payment_status?: PaymentStatus;
          amount?: number | null;
          stripe_payment_intent?: string | null;
          guest_name?: string | null;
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
        Insert: { booking_id: string; policy_id: string; user_id?: string | null; policy_title?: string };
        Update: never;
        Relationships: [];
      };
      packages: {
        Row: { id: string; provider_id: string; activity_ids: string[] | null; name: string; credits: number; price_cents: number; active: boolean; created_at: string; validity_days: number | null; expiry_date: string | null; allowed_weekday: number | null; allowed_start_time: string | null; starts_at: string | null; available_until: string | null };
        Insert: { provider_id: string; activity_ids?: string[] | null; name: string; credits: number; price_cents: number; active?: boolean; validity_days?: number | null; expiry_date?: string | null; allowed_weekday?: number | null; allowed_start_time?: string | null; starts_at?: string | null; available_until?: string | null };
        Update: { name?: string; credits?: number; price_cents?: number; active?: boolean; activity_ids?: string[] | null; validity_days?: number | null; expiry_date?: string | null; allowed_weekday?: number | null; allowed_start_time?: string | null; starts_at?: string | null; available_until?: string | null };
        Relationships: [];
      };
      package_purchases: {
        Row: { id: string; user_id: string; package_id: string; provider_id: string; credits_total: number; credits_remaining: number; status: 'active' | 'used' | 'expired'; stripe_payment_intent: string | null; created_at: string; expires_at: string | null };
        Insert: { user_id: string; package_id: string; provider_id: string; credits_total: number; credits_remaining: number };
        Update: { credits_remaining?: number; status?: 'active' | 'used' | 'expired' };
        Relationships: [
          {
            foreignKeyName: 'package_purchases_provider_id_fkey';
            columns: ['provider_id'];
            isOneToOne: false;
            referencedRelation: 'providers';
            referencedColumns: ['id'];
          },
        ];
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
      leads: {
        Row: { id: string; email: string; source: string | null; child_age_months: number | null; created_at: string };
        Insert: { email: string; source?: string | null; child_age_months?: number | null };
        Update: { email?: string; source?: string | null; child_age_months?: number | null };
        Relationships: [];
      };
    };
    Views: { [_ in never]: never };
    Functions: {
      save_push_subscription: {
        Args: { p_endpoint: string; p_p256dh: string; p_auth: string };
        Returns: void;
      };
      delete_push_subscription: {
        Args: { p_endpoint: string };
        Returns: void;
      };
      upcoming_activity_sessions: {
        Args: { p_activity_id: string; p_limit?: number };
        Returns: {
          id: string; activity_id: string; starts_at: string; ends_at: string;
          capacity: number | null; location_id: string | null; price: number | null;
          status: 'scheduled' | 'cancelled'; bookings_paused: boolean;
          teacher_name: string | null; studio: string | null;
          wix_slot_key: string | null; wix_remaining_capacity: number | null;
          created_at: string; allow_cancellation: boolean | null;
          cancellation_cutoff_hours: number | null; cancellation_refund_mode: 'refund' | 'none' | null;
          allow_rescheduling: boolean | null; reschedule_cutoff_hours: number | null;
          booking_cutoff_minutes: number | null;
          // Wix Events: the (local) wix_events row this date is.
          wix_event_id: string | null;
          // Multi-day events: the calendar day this session is.
          wix_day: string | null;
          // A trial session (00292).
          is_trial?: boolean;
        }[];
      };
      my_make_up_credit: {
        Args: Record<string, never>;
        Returns: { provider_id: string; business_name: string; logo_url: string | null; balance_cents: number; next_expiry: string | null; lots: number }[];
      };
      my_booking_activities: {
        Args: { p_booking_ids: string[] };
        Returns: { booking_id: string; slug: string | null; title: string | null }[];
      };
      redeem_make_up_token: {
        Args: { p_token_id: string; p_session_id: string; p_policies?: string[]; p_medical?: string | null; p_info?: string | null };
        Returns: string;
      };
      redeem_package_credit: {
        Args: {
          p_purchase_id: string; p_session_id: string;
          p_child_id?: string | null; p_policies?: string[];
          p_wix_booking_id?: string | null; p_quantity?: number;
          p_medical?: string | null; p_info?: string | null;
          p_guest_names?: string[];
        };
        Returns: { status: string; waitlisted_count: number }[];
      };
      book_party: {
        Args: {
          p_session_id: string; p_child_id?: string | null;
          p_guest_names?: string[]; p_policies?: string[];
          p_medical?: string | null; p_info?: string | null;
        };
        Returns: { group_id: string; status: string; waitlisted_count: number }[];
      };
      cancel_booking: {
        Args: { p_booking_id: string };
        Returns: undefined;
      };
      cancel_booking_group: {
        Args: { p_group_id: string };
        Returns: undefined;
      };
      rename_booking_guest: {
        Args: { p_booking_id: string; p_name: string | null };
        Returns: undefined;
      };
      mark_own_attendance: {
        Args: { p_booking_id: string; p_status: 'present' | 'absent' };
        Returns: string;
      };
      reschedule_booking: {
        Args: { p_booking_id: string; p_new_session_id: string };
        Returns: string;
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
      // 00242: "First L." per review of an activity (parent profiles stay private).
      activity_review_authors: {
        Args: { p_activity_id: string };
        Returns: { review_id: string; author: string | null }[];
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
          p_region_order?: string[] | null;
          p_limit?: number;
          p_offset?: number;
          p_categories?: string[] | null;
          p_age_min_months?: number | null;
          p_age_max_months?: number | null;
          p_regions?: string[] | null;
          p_max_price?: number | null;
          p_date_from?: string | null;
          p_date_to?: string | null;
          p_time_min?: number | null;
          p_time_max?: number | null;
        };
        Returns: ActivitySearchResult[];
      };
      // The shared filter/join core search_activities wraps — called directly
      // for the Explore map, which needs every match, not one page. See
      // migration 00166.
      matching_activities: {
        Args: {
          p_query?: string | null;
          p_category_slug?: string | null;
          p_categories?: string[] | null;
          p_age_months?: number | null;
          p_age_min_months?: number | null;
          p_age_max_months?: number | null;
          p_date?: string | null;
          p_date_from?: string | null;
          p_date_to?: string | null;
          p_time_min?: number | null;
          p_time_max?: number | null;
          p_regions?: string[] | null;
          p_max_price?: number | null;
          p_lat?: number | null;
          p_lng?: number | null;
          p_radius_km?: number | null;
        };
        Returns: ActivitySearchResult[];
      };
      // The per-option counts Explore's mobile filter sheets show. See
      // migration 00166.
      search_activity_facets: {
        Args: {
          p_query?: string | null;
          p_category_slug?: string | null;
          p_categories?: string[] | null;
          p_age_months?: number | null;
          p_age_min_months?: number | null;
          p_age_max_months?: number | null;
          p_date?: string | null;
          p_date_from?: string | null;
          p_date_to?: string | null;
          p_time_min?: number | null;
          p_time_max?: number | null;
          p_regions?: string[] | null;
          p_max_price?: number | null;
          p_lat?: number | null;
          p_lng?: number | null;
          p_radius_km?: number | null;
        };
        Returns: { facet: string; key: string; cnt: number }[];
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
/** A vendor's own consent / waiver / disclosure, shown at booking. */
export type ProviderPolicy = Database['public']['Tables']['provider_policies']['Row'];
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
  provider_id: string | null;
  provider_name: string | null;
  address: string | null;
  region: SgRegion | null;
  duration_mins: number | null;
  /** True when the class can be booked on BabyBrain (no external booking URL). */
  instant_book: boolean;
  image_source: string | null;
  cover_image_url: string | null;
  provider_logo_url: string | null;
  provider_cover_image_url: string | null;
  provider_gallery_urls: string[] | null;
  category_2_slug?: string | null;
  category_2_name?: string | null;
  is_course?: boolean | null;
  run_starts_at?: string | null;
  run_ends_at?: string | null;
  /** Added in migration 00166 — computed server-side, see matching_activities. */
  areas: SgRegion[] | null;
  venues: { name: string | null; lat: number; lng: number; region: SgRegion | null }[] | null;
  /** Only present on search_activities rows (not matching_activities/facets). */
  total_count?: number | null;
}

/** Singapore areas used by the Explore "Area" filter and shown on cards. */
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

/** "45 min" / "1h 30m" from a duration in minutes. A whole number of days — a
 *  camp Wix sends as one midnight-to-midnight occurrence — reads as "3 days"
 *  rather than "72h", which is not how anyone thinks of it. Any other length
 *  over a day (40 hours, say) is blank: it is a span, and reading it as hours
 *  or as days would both mislead. */
export function formatDuration(mins: number | null | undefined): string {
  if (!mins || mins <= 0) return '';
  const DAY = 24 * 60;
  if (mins >= DAY) {
    if (mins % DAY !== 0) return '';
    const d = mins / DAY;
    return `${d} ${d === 1 ? 'day' : 'days'}`;
  }
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m ? `${h}h ${m}m` : `${h}h`;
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

/** A child's age in whole months from an ISO date of birth. */
export function ageInMonths(dateOfBirth: string): number {
  const dob = new Date(dateOfBirth);
  const now = new Date();
  let months =
    (now.getFullYear() - dob.getFullYear()) * 12 + (now.getMonth() - dob.getMonth());
  if (now.getDate() < dob.getDate()) months -= 1;
  return Math.max(0, months);
}

/** Age like "2y 3m" from an ISO date of birth. */
export function formatChildAge(dateOfBirth: string): string {
  const months = ageInMonths(dateOfBirth);
  return `${Math.floor(months / 12)}y ${months % 12}m`;
}
