import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { LoadingRows } from '@/components/Skeletons';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { User, MapPin, Users, Shield, Store, Pencil, FileText, ImageUp, Globe, Mail, Phone, MessageCircle, Hash, CheckCircle, Plus, X, Save, Plug, Eye, EyeOff, RefreshCw, LogOut, Copy, Check, ExternalLink, ChevronDown, Trash2, ScrollText, Lock, Megaphone, Crop, Bell, AtSign } from 'lucide-react';
import { SOCIAL_KEYS, SOCIAL_LABEL, socialUrl } from '@/lib/socialLinks';
import { Button } from '@/components/ui/button';
import { WixApiKeyHelp, WixApiKeyHelpTrigger } from '@/components/WixApiKeyHelp';
import { RainbowLoader } from '@/components/ui/rainbow-loader';
import { Progress } from '@/components/ui/progress';
import { cn } from '@/lib/utils';
import { supabase } from '@/lib/supabase';
import { resizeImage } from '@/lib/resizeImage';
import { PhotoEditorDialog } from '@/components/PhotoEditorDialog';
import { SKIP_EDITOR_TYPES } from '@/lib/usePhotoEditor';
import { apiPost, apiGet, ApiError } from '@/lib/api';
import { geocodePostal } from '@/lib/geocode';
import { useAuth } from '@/auth/AuthProvider';
import type { VendorCategory } from '@/lib/database.types';
import { VENDOR_CATEGORIES } from '@/lib/categories';
import { SelectField, Opt } from '@/components/ui/select-field';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { PushSettings } from '@/components/PushSettings';

const settingsTabs = [
  { id: 'profile', label: 'Profile', icon: User },
  { id: 'team', label: 'Team', icon: Users },
  // "Waivers & consents" moved to Activities → Policy & consent management
  // (alongside the medical-disclosure control), so a vendor manages every
  // booking gate for a class in one place.
  { id: 'compliance', label: 'Compliance', icon: Shield },
  { id: 'notifications', label: 'Notifications', icon: Bell },
  { id: 'integrations', label: 'Integrate your business', icon: Plug },
];

// In-router navigation on purpose: a new-tab link leaves the vendor app's context, and on devices with the
// parent app installed (scope "/") the OS/browser can hand that URL to the parent app instead.
const LEGAL_DOC_ROWS = [
  { icon: FileText, label: 'Terms of Service', to: '/terms#tos' },
  { icon: ScrollText, label: 'Terms of Use', to: '/terms#tou' },
  { icon: Lock, label: 'Privacy Policy', to: '/terms#privacy' },
];

// Worded exactly as the checkbox vendors tick on Claim your business.
const MARKETING_CONSENT_TEXT =
  "I agree and consent to receive marketing communications from BabyBrain to update me on offers, promotions, discounts, events, news, etc. relating to BabyBrain's products and services via any means of communication such as via email.";

const complianceRowClass = 'flex items-center gap-3 p-3 bg-gray-50 rounded-xl';

function AcceptedPill() {
  return (
    <span className="flex items-center gap-1 px-2 py-1 bg-green-300 text-green-800 text-xs rounded-full">
      <CheckCircle className="w-3 h-3" />
      Accepted
    </span>
  );
}

function ComplianceTab({ justUnsubscribed = false }: { justUnsubscribed?: boolean }) {
  const { provider, refreshProvider } = useAuth();
  const [consentOpen, setConsentOpen] = useState(false);
  const [consentBusy, setConsentBusy] = useState(false);
  // One checkbox on Claim your business covers all three documents.
  const termsAccepted = !!provider?.vendor_terms_accepted_at;
  const marketingAccepted = !!provider?.marketing_consent_at;

  async function setMarketingConsent(consented: boolean) {
    if (!provider) return;
    setConsentBusy(true);
    try {
      await supabase
        .from('providers')
        .update({ marketing_consent_at: consented ? new Date().toISOString() : null })
        .eq('id', provider.id);
      await refreshProvider();
    } finally {
      setConsentBusy(false);
    }
  }

  return (
    <div className="max-w-2xl bg-white rounded-xl border border-gray-200 p-6">
      <div className="mb-5 flex flex-col items-center gap-2 text-center sm:flex-row sm:items-center sm:gap-3 sm:text-left">
        <div className="w-10 h-10 rounded-xl bg-purple-100 flex items-center justify-center"><Shield className="w-5 h-5 text-purple-600" /></div>
        <div>
          <h3 className="font-semibold text-gray-900">Compliance</h3>
          <p className="text-xs text-gray-500">Ensure your profile is compliant and up to date.</p>
        </div>
      </div>
      {justUnsubscribed && (
        <div className="mb-4 rounded-xl border border-green-300 bg-green-50 px-4 py-3 text-sm font-semibold text-green-700">
          You've been unsubscribed from marketing emails.
        </div>
      )}
      <div className="space-y-3">
        {LEGAL_DOC_ROWS.map((row) => (
          <Link
            key={row.label}
            to={row.to}
            className={cn(complianceRowClass, 'cursor-pointer hover:bg-gray-100')}
          >
            <div className="w-8 h-8 rounded-lg flex items-center justify-center bg-green-100"><row.icon className="w-4 h-4 text-green-600" /></div>
            <div className="flex-1 text-sm font-medium text-gray-900">{row.label}</div>
            {termsAccepted && <AcceptedPill />}
            <ExternalLink className="w-4 h-4 text-gray-400" aria-hidden="true" />
          </Link>
        ))}

        <div className="bg-gray-50 rounded-xl">
          <button
            type="button"
            onClick={() => setConsentOpen((v) => !v)}
            aria-expanded={consentOpen}
            className={cn(complianceRowClass, 'w-full text-left cursor-pointer hover:bg-gray-100')}
          >
            <div className="w-8 h-8 rounded-lg flex items-center justify-center bg-green-100"><Megaphone className="w-4 h-4 text-green-600" /></div>
            <div className="flex-1 text-sm font-medium text-gray-900">Marketing Consent</div>
            {marketingAccepted && <AcceptedPill />}
            <ChevronDown className={cn('w-4 h-4 text-gray-400 transition-transform', consentOpen && 'rotate-180')} />
          </button>
          {consentOpen && (
            <div className="px-4 pb-4 pl-14">
              <p className="text-sm leading-relaxed text-gray-600">{MARKETING_CONSENT_TEXT}</p>
              <Button
                type="button"
                variant={marketingAccepted ? 'outline' : 'default'}
                size="sm"
                className="mt-3"
                disabled={consentBusy}
                onClick={() => setMarketingConsent(!marketingAccepted)}
              >
                {consentBusy ? 'Saving…' : marketingAccepted ? 'Unsubscribe' : 'Subscribe'}
              </Button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

type Member = { id: string; user_id: string; role: string; invited_email: string | null; status: string };
/* Basic per-member details (Settings -> Team), keyed by user_id. Email and
   role are deliberately not here — they're shown read-only from the row
   above / auth (see the "Member details" panel). */
type MemberProfileLite = { full_name: string | null; job_title: string | null; phone: string | null };

/* QA 21/08: "under settings, edit profile, there is nowhere to edit
   photos/videos. Display photo will be the logo. More photos/videos will be on
   the profile." logo_url was the only image anywhere in here — cover_image_url
   existed on the row but was never editable, and there was nowhere at all for
   extra photos or video. */
const emptyProfileForm = {
  business_name: '', vendor_category: '' as VendorCategory | '', description: '',
  logo_url: '', cover_image_url: '', contact_phone: '', contact_email: '', whatsapp: '', website: '',
  instagram: '', tiktok: '', facebook: '',
  address: '', postal_code: '', uen: '',
  gallery_urls: [] as string[],
};

/** The saved social pages (providers.social is free-form JSON, also written by the admin portal). */
const socialOf = (p: { social?: unknown }) =>
  ((p.social && typeof p.social === 'object' && !Array.isArray(p.social) ? p.social : {}) as Record<string, string | null | undefined>);

export default function SettingsPage() {
  const { provider, role, session, refreshProvider, signOut } = useAuth();
  const canManage = role === 'owner' || role === 'manager';
  const [justUnsubscribed, setJustUnsubscribed] = useState(false);

  /* Deep-linkable: "Add a Location" on the dashboard and the Locations tab in
     Activities both land here and should highlight Locations, not Profile. */
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const wanted = (searchParams.get('tab') || '').toLowerCase();
  const [activeTab, setActiveTab] = useState(
    settingsTabs.some((t) => t.id === wanted) ? wanted : 'profile'
  );
  useEffect(() => {
    if (settingsTabs.some((t) => t.id === wanted) && wanted !== activeTab) setActiveTab(wanted);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted]);
  const selectTab = (id: string) => {
    setActiveTab(id);
    setSearchParams(id === 'profile' ? {} : { tab: id }, { replace: true });
  };

  /* Locations moved to the Activities page (QA 28/08 — "it doesn't make sense
     to have locations in settings and weird redirecting from activities to
     there"). Old links and bookmarks are forwarded rather than 404'd, keeping
     the ?new=location deep-link that opens the add form straight away. */
  useEffect(() => {
    if (searchParams.get('tab') === 'locations') {
      const wantsNew = searchParams.get('new') === 'location';
      navigate(`/activities?tab=locations${wantsNew ? '&new=location' : ''}`, { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams]);

  const [team, setTeam] = useState<Member[]>([]);
  const [teamLoaded, setTeamLoaded] = useState(false);
  const [profiles, setProfiles] = useState<Record<string, MemberProfileLite>>({});
  const [expandedMember, setExpandedMember] = useState<string | null>(null);
  const [isEditingProfile, setIsEditingProfile] = useState(false);
  const [form, setForm] = useState(emptyProfileForm);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [uploadingLogo, setUploadingLogo] = useState(false);
  const [uploadingGallery, setUploadingGallery] = useState(false);
  // Position in the catalogue of the photo open in the photo editor.
  const [cropIdx, setCropIdx] = useState<number | null>(null);
  // What the photo editor is working on for the logo: a freshly picked file, or the stored logo's URL.
  const [logoSource, setLogoSource] = useState<File | string | null>(null);
  // Catalogue photos picked but not yet through the editor (one at a time).
  const [galleryQueue, setGalleryQueue] = useState<File[]>([]);
  const [galleryTotal, setGalleryTotal] = useState(0);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<'manager' | 'staff'>('staff');
  const [inviting, setInviting] = useState(false);
  const [inviteMsg, setInviteMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [removeErr, setRemoveErr] = useState<{ id: string; text: string } | null>(null);
  const [removeTarget, setRemoveTarget] = useState<Member | null>(null);

  const isOwner = role === 'owner';

  /* Re-pull the team's basic details. Called on load and after any member
     panel saves its row. */
  const refreshProfiles = () => {
    if (!provider) return;
    supabase
      .from('provider_member_profiles')
      .select('user_id, full_name, job_title, phone')
      .eq('provider_id', provider.id)
      .then(({ data }) =>
        setProfiles(
          Object.fromEntries(
            (data ?? []).map((p) => [
              p.user_id,
              { full_name: p.full_name, job_title: p.job_title, phone: p.phone },
            ])
          )
        )
      );
  };

  useEffect(() => {
    if (!provider) return;
    setForm({
      business_name: provider.business_name ?? '',
      vendor_category: (provider.vendor_category ?? '') as VendorCategory | '',
      description: provider.description ?? '',
      logo_url: provider.logo_url ?? '',
      cover_image_url: provider.cover_image_url ?? '',
      contact_phone: provider.contact_phone ?? '',
      contact_email: provider.contact_email ?? '',
      whatsapp: provider.whatsapp ?? '',
      website: provider.website ?? '',
      instagram: socialOf(provider).instagram ?? '',
      tiktok: socialOf(provider).tiktok ?? '',
      facebook: socialOf(provider).facebook ?? '',
      address: provider.address ?? '',
      postal_code: provider.postal_code ?? '',
      uen: provider.uen ?? '',
      gallery_urls: provider.gallery_urls ?? [],
    });
    supabase.from('provider_members').select('id, user_id, role, invited_email, status').eq('provider_id', provider.id)
      .then(({ data }) => { setTeam((data as Member[]) ?? []); setTeamLoaded(true); });
    refreshProfiles();

    /* Deep link from "Save your listing" and its pencils (`/settings?edit=1`):
       open the profile editor straight away rather than dropping the vendor on
       a read-only view with a small "Edit" button to hunt for. Handled here so
       it waits for `provider` (hence `role`) to load; the flag is then stripped
       so Cancel returns to view mode and a reload doesn't re-arm it. */
    if (searchParams.get('edit') === '1') {
      setActiveTab('profile');
      if (role === 'owner' || role === 'manager') setIsEditingProfile(true);
      const next = new URLSearchParams(searchParams);
      next.delete('edit');
      setSearchParams(next, { replace: true });
    }

    // The "Unsubscribe" link in every provider_* email footer
    // (lib/emails/render.ts) points at /vendor/#/settings?tab=compliance&unsubscribe=1
    // — until now nothing here read that param, so the link silently did nothing.
    if (searchParams.get('unsubscribe') === '1') {
      supabase
        .from('providers')
        .update({ marketing_consent_at: null })
        .eq('id', provider.id)
        .then(() => {
          refreshProvider();
          setJustUnsubscribed(true);
          setActiveTab('compliance');
          setSearchParams({ tab: 'compliance' }, { replace: true });
        });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [provider]);

  /** Uploads one image and returns its public URL, or null after reporting why. */
  async function uploadImage(original: File, kind: string, opts?: { edited?: boolean }): Promise<string | null> {
    if (!provider) return null;
    setProfileError(null);
    // Anything that came out of the photo editor is already sized and compressed; running it
    // through resizeImage again would only lose quality.
    const file = opts?.edited ? original : await resizeImage(original);
    const path = `${provider.id}/${kind}-${Date.now()}-${file.name.replace(/[^a-zA-Z0-9.-]+/g, '_')}`;
    const { error } = await supabase.storage.from('activity-images').upload(path, file, { upsert: true, cacheControl: '2592000' });
    if (error) { setProfileError(`Upload failed: ${error.message}`); return null; }
    return supabase.storage.from('activity-images').getPublicUrl(path).data.publicUrl;
  }

  /** Uploads the logo (edited in the photo editor, or the untouched original) and points the profile at it. */
  async function uploadLogo(file: File, opts?: { edited?: boolean }) {
    setUploadingLogo(true);
    const url = await uploadImage(file, 'logo', opts);
    setUploadingLogo(false);
    if (!url) throw new Error('The upload failed. Please try again.');
    setForm((f) => ({ ...f, logo_url: url }));
  }

  /** A picked logo goes through the photo editor, except formats it can't re-encode (GIF, SVG). */
  async function pickLogo(file: File) {
    if (SKIP_EDITOR_TYPES.includes(file.type)) {
      try { await uploadLogo(file); } catch { /* uploadImage already reported why */ }
      return;
    }
    setLogoSource(file);
  }

  const GALLERY_MAX = 9;

  /** Swaps a catalogue photo for its edited version, in the same position. */
  async function replaceGalleryImage(index: number, file: File) {
    const url = await uploadImage(file, 'photo', { edited: true });
    if (!url) throw new Error('The upload failed. Please try again.');
    setForm((f) => ({ ...f, gallery_urls: f.gallery_urls.map((u, j) => (j === index ? url : u)) }));
  }

  /** Adds one photo to the end of the catalogue, within the cap. */
  async function addGalleryImage(file: File, opts?: { edited?: boolean }) {
    const url = await uploadImage(file, 'photo', opts);
    if (!url) throw new Error('The upload failed. Please try again.');
    setForm((f) => ({ ...f, gallery_urls: [...f.gallery_urls, url].slice(0, GALLERY_MAX) }));
  }

  /** Queues the picked photos for the editor, one at a time; GIF/SVG go up untouched. */
  async function uploadGallery(files: FileList) {
    const room = GALLERY_MAX - form.gallery_urls.length;
    if (room <= 0) return;
    const picked = Array.from(files).slice(0, room);
    const direct = picked.filter((f) => SKIP_EDITOR_TYPES.includes(f.type));
    const editable = picked.filter((f) => !SKIP_EDITOR_TYPES.includes(f.type));
    if (direct.length) {
      setUploadingGallery(true);
      for (const f of direct) { try { await addGalleryImage(f); } catch { /* reported by uploadImage */ } }
      setUploadingGallery(false);
    }
    setGalleryQueue(editable);
    setGalleryTotal(editable.length);
  }

  async function saveProfile() {
    if (!provider) return;
    const badSocial = SOCIAL_KEYS.find((k) => form[k].trim() && !socialUrl(k, form[k]));
    if (badSocial) {
      setProfileError(`That doesn't look like a ${SOCIAL_LABEL[badSocial]} page. Enter your handle (e.g. @yourname) or the link to your page.`);
      return;
    }
    setSaving(true);
    setSaved(false);
    setProfileError(null);
    // Only worth a lookup when the postal code actually moved.
    const coords =
      form.postal_code && form.postal_code !== (provider.postal_code ?? '')
        ? await geocodePostal(form.postal_code)
        : null;
    const { error } = await supabase.from('providers').update({
      business_name: form.business_name,
      vendor_category: form.vendor_category || null,
      description: form.description,
      logo_url: form.logo_url || null,
      cover_image_url: form.cover_image_url || null,
      gallery_urls: form.gallery_urls,
      contact_phone: form.contact_phone || null,
      contact_email: form.contact_email || null,
      whatsapp: form.whatsapp || null,
      website: form.website || null,
      social: {
        ...socialOf(provider),
        instagram: form.instagram.trim() || null,
        tiktok: form.tiktok.trim() || null,
        facebook: form.facebook.trim() || null,
      },
      address: form.address || null,
      postal_code: form.postal_code || null,
      /* Re-geocode from the postal code so a moved business moves its map pin
         and area with it. Without this the address text changed but the
         coordinates (and so the Explore pin, the region and the distance sort)
         stayed at the old place. Best-effort: a failed lookup leaves the
         existing coordinates rather than blocking the save. */
      ...(coords ? { latitude: coords.latitude, longitude: coords.longitude } : {}),
      uen: form.uen || null,
    }).eq('id', provider.id);
    setSaving(false);
    if (error) { setProfileError(error.message); return; }
    setSaved(true);
    setIsEditingProfile(false);
    await refreshProvider();
    window.setTimeout(() => setSaved(false), 4000);
  }

  function cancelEditProfile() {
    if (provider) {
      setForm({
        business_name: provider.business_name ?? '',
        vendor_category: (provider.vendor_category ?? '') as VendorCategory | '',
        description: provider.description ?? '',
        logo_url: provider.logo_url ?? '',
        cover_image_url: provider.cover_image_url ?? '',
        contact_phone: provider.contact_phone ?? '',
        contact_email: provider.contact_email ?? '',
        whatsapp: provider.whatsapp ?? '',
        website: provider.website ?? '',
        instagram: socialOf(provider).instagram ?? '',
        tiktok: socialOf(provider).tiktok ?? '',
        facebook: socialOf(provider).facebook ?? '',
        address: provider.address ?? '',
        postal_code: provider.postal_code ?? '',
        uen: provider.uen ?? '',
        gallery_urls: provider.gallery_urls ?? [],
      });
    }
    setProfileError(null);
    setIsEditingProfile(false);
  }

  async function inviteMember() {
    if (!provider || !inviteEmail.trim()) return;
    setInviting(true);
    setInviteMsg(null);
    try {
      const res = await apiPost<{
        ok: boolean;
        linked: boolean;
        account_created: boolean;
        set_password_email_sent: boolean;
      }>('/api/vendor/staff/invite', {
        provider_id: provider.id,
        email: inviteEmail.trim(),
        role: inviteRole,
      });
      setInviteMsg({
        ok: true,
        text: res.set_password_email_sent
          ? 'Added to your team — we emailed them a link to set a password and sign in.'
          : 'Added to your team — they already have an account.',
      });
      setInviteEmail('');
      const { data } = await supabase
        .from('provider_members')
        .select('id, user_id, role, invited_email, status')
        .eq('provider_id', provider.id);
      setTeam((data as Member[]) ?? []);
    } catch (e) {
      setInviteMsg({ ok: false, text: e instanceof Error ? e.message : 'Invite failed' });
    } finally {
      setInviting(false);
    }
  }

  async function removeMember(m: Member) {
    if (!provider) return;
    const who = profiles[m.user_id]?.full_name || m.invited_email || 'this member';
    setRemovingId(m.id);
    setRemoveErr(null);
    try {
      await apiPost('/api/vendor/staff/remove', { provider_id: provider.id, user_id: m.user_id });
      setExpandedMember(null);
      setRemoveTarget(null);
      const { data } = await supabase
        .from('provider_members')
        .select('id, user_id, role, invited_email, status')
        .eq('provider_id', provider.id);
      setTeam((data as Member[]) ?? []);
      refreshProfiles();
      toast.success(`Removed ${who} from the team.`);
    } catch (e) {
      const text = e instanceof Error ? e.message : 'Could not remove this member.';
      setRemoveErr({ id: m.id, text });
      setRemoveTarget(null);
      toast.error(`Could not remove ${who}.`, { description: text });
    } finally {
      setRemovingId(null);
    }
  }

  const inputCls = 'w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-pink-300';
  const categoryLabel = VENDOR_CATEGORIES.find((c) => c.value === form.vendor_category)?.label;

  return (
    <div className="relative">
      <div className="flex flex-col items-center gap-3 px-4 py-5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:px-8">
        <div className="w-full text-center sm:w-auto sm:text-left">
          <h1 className="text-2xl font-bold text-gray-900">Settings</h1>
          <p className="text-sm text-gray-500 mt-1">Manage your business profile, locations, team and compliance.</p>
        </div>
        <Button
          variant="outline"
          onClick={() => signOut()}
          className="gap-2 rounded-full border-gray-300 text-gray-700 hover:bg-gray-50"
        >
          <LogOut className="w-4 h-4" />
          Sign out
        </Button>
      </div>

      <div className="px-4 pb-8 sm:px-8">
        <div className="flex gap-1 bg-gray-100 rounded-xl p-1 mb-6 overflow-x-auto">
          {settingsTabs.map((tab) => (
            <button key={tab.id} onClick={() => selectTab(tab.id)}
              className={cn('flex shrink-0 items-center gap-2 whitespace-nowrap px-5 py-2.5 rounded-lg text-sm font-medium transition-colors',
                activeTab === tab.id ? 'bg-white text-[#FA4D8D] shadow-sm' : 'text-gray-600 hover:text-gray-900')}>
              <tab.icon className="w-4 h-4" />
              {tab.label}
            </button>
          ))}
        </div>

        {/* Profile — everything that shows on the public listing, in one
            detailed page. View mode by default; the pencil switches to edit. */}
        {activeTab === 'profile' && (
          <div className="max-w-3xl bg-white rounded-xl border border-gray-200 p-6">
            <div className="flex items-start justify-between mb-6">
              <div className="flex items-center gap-4">
                <div className="flex-shrink-0">
                <div className="relative w-20 h-20 rounded-2xl bg-pink-100 flex items-center justify-center overflow-hidden">
                  {/* object-contain: a logo comes in any shape and is never cropped. */}
                  {form.logo_url ? <img src={form.logo_url} alt="" className="w-full h-full object-contain" /> : <Store className="w-9 h-9 text-[#FA4D8D]" />}
                  {isEditingProfile && (
                    <label className={cn('absolute inset-0 flex items-center justify-center bg-black/40 text-white cursor-pointer', uploadingLogo && 'opacity-70 pointer-events-none')}>
                      <ImageUp className="w-5 h-5" />
                      <input type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void pickLogo(f); }} />
                    </label>
                  )}
                </div>
                {isEditingProfile && form.logo_url && (
                  <button type="button" onClick={() => setLogoSource(form.logo_url)}
                    className="mt-1.5 w-20 text-center text-[11px] font-semibold text-[#FA4D8D] hover:underline">
                    Edit logo
                  </button>
                )}
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <h3 className="text-xl font-bold text-gray-900">{form.business_name || 'Your business'}</h3>
                    {canManage && !isEditingProfile && (
                      <button
                        onClick={() => setIsEditingProfile(true)}
                        title="Edit profile"
                        aria-label="Edit profile"
                        className="grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-gray-200 text-gray-700 hover:bg-gray-50 sm:hidden"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                  {categoryLabel && <p className="text-sm text-gray-500">{categoryLabel}</p>}
                  <div className="flex items-center gap-2 mt-1.5">
                    <Progress value={completion(form)} className="w-32 h-2" />
                    <span className="text-xs font-semibold text-gray-500">{completion(form)}% complete</span>
                  </div>
                </div>
              </div>
              {canManage && !isEditingProfile && (
                <button onClick={() => setIsEditingProfile(true)} title="Edit profile" className="hidden items-center gap-1.5 px-3 py-2 rounded-lg border border-gray-200 text-sm font-medium text-gray-700 hover:bg-gray-50 sm:flex">
                  <Pencil className="w-3.5 h-3.5" /> Edit
                </button>
              )}
            </div>

            {profileError && <div className="mb-4 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{profileError}</div>}

            {!isEditingProfile ? (
              <div className="space-y-6">
                <section>
                  <h4 className="text-xs font-semibold uppercase tracking-wide text-gray-400 mb-2">About</h4>
                  <p className="text-sm text-gray-700 whitespace-pre-wrap">{form.description || <span className="text-gray-400">No description yet.</span>}</p>
                </section>
                <section className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <ReadField icon={Phone} label="Phone" value={form.contact_phone} />
                  <ReadField icon={Mail} label="Email" value={form.contact_email} />
                  <ReadField icon={MessageCircle} label="WhatsApp" value={form.whatsapp} />
                  <ReadField icon={Globe} label="Website" value={form.website} />
                  {SOCIAL_KEYS.map((k) => <ReadField key={k} icon={AtSign} label={SOCIAL_LABEL[k]} value={form[k]} />)}
                </section>
                <section className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <ReadField icon={MapPin} label="Address" value={form.address} />
                  <ReadField icon={Hash} label="UEN" value={form.uen} />
                </section>
                <section>
                  <h4 className="text-xs font-semibold uppercase tracking-wide text-gray-400 mb-2">
                    Catalogue {form.gallery_urls.length > 0 && `(${form.gallery_urls.length}/${GALLERY_MAX})`}
                  </h4>
                  {form.gallery_urls.length > 0 ? (
                    <div className="flex flex-wrap gap-2">
                      {form.gallery_urls.map((url, i) => (
                        <div key={`${url}-${i}`} className="h-16 w-16 shrink-0 overflow-hidden rounded-lg bg-gray-100">
                          <img src={url} alt="" className="h-full w-full object-cover" />
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-sm text-gray-400">
                      No catalogue photos yet — used as the default photos for any activity that doesn&rsquo;t have its own.
                    </p>
                  )}
                </section>
              </div>
            ) : (
              <div className="space-y-5">
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label className="text-xs text-gray-500 mb-1 block">Business name</label>
                    <input className={inputCls} value={form.business_name} onChange={(e) => setForm({ ...form, business_name: e.target.value })} />
                  </div>
                  <div>
                    <label className="text-xs text-gray-500 mb-1 block">Category</label>
                    <SelectField className={inputCls} value={form.vendor_category} onChange={(v) => setForm({ ...form, vendor_category: v as VendorCategory })} placeholder="Select a category" aria-label="Category">
                      <Opt value="">Select a category</Opt>
                      {VENDOR_CATEGORIES.map((c) => <Opt key={c.value} value={c.value}>{c.label}</Opt>)}
                    </SelectField>
                  </div>
                </div>
                <div>
                  <label className="text-xs text-gray-500 mb-1 block">Business description</label>
                  <textarea rows={3} className={cn(inputCls, 'resize-none')} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
                </div>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label className="text-xs text-gray-500 mb-1 block">Phone number</label>
                    <input className={inputCls} value={form.contact_phone} onChange={(e) => setForm({ ...form, contact_phone: e.target.value })} />
                  </div>
                  <div>
                    <label className="text-xs text-gray-500 mb-1 block">Email</label>
                    <input className={inputCls} value={form.contact_email} onChange={(e) => setForm({ ...form, contact_email: e.target.value })} />
                  </div>
                  <div>
                    <label className="text-xs text-gray-500 mb-1 block">WhatsApp</label>
                    <input className={inputCls} value={form.whatsapp} onChange={(e) => setForm({ ...form, whatsapp: e.target.value })} />
                  </div>
                  <div>
                    <label className="text-xs text-gray-500 mb-1 block">Website</label>
                    <input className={inputCls} value={form.website} onChange={(e) => setForm({ ...form, website: e.target.value })} />
                  </div>
                  {SOCIAL_KEYS.map((k) => (
                    <div key={k}>
                      <label htmlFor={`social-${k}`} className="text-xs text-gray-500 mb-1 block">{SOCIAL_LABEL[k]}</label>
                      <input id={`social-${k}`} className={inputCls} placeholder="@yourname or a link" value={form[k]} onChange={(e) => setForm({ ...form, [k]: e.target.value })} />
                    </div>
                  ))}
                </div>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label className="text-xs text-gray-500 mb-1 block">Address</label>
                    <input className={inputCls} value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} />
                  </div>
                  <div>
                    <label className="text-xs text-gray-500 mb-1 block">UEN</label>
                    <input className={inputCls} value={form.uen} onChange={(e) => setForm({ ...form, uen: e.target.value })} />
                  </div>
                </div>
                {/* Photos (QA 21/08). The logo above is the display photo;
                    everything here is the rest of the public profile. */}
                <div className="space-y-4 border-t border-gray-100 pt-4">
                  <div>
                    <h4 className="text-sm font-semibold text-gray-900">Photos</h4>
                    {/* No separate "cover photo" — your logo above already is the
                        default photo shown wherever one's needed (e.g. a class
                        with none of its own); catalogue photos follow it. One
                        clear cover, not two competing fields. */}
                    <p className="text-xs text-gray-500">Your logo above is the default cover photo. These appear on your public profile.</p>
                  </div>

                  <div>
                    {logoSource && (
                      <PhotoEditorDialog
                        source={logoSource}
                        kind="logo"
                        heading={typeof logoSource === 'string' ? 'Edit logo' : 'Add your logo'}
                        onCancel={() => setLogoSource(null)}
                        onSave={async (f) => { await uploadLogo(f, { edited: true }); setLogoSource(null); }}
                        onUseOriginal={typeof logoSource === 'string' ? undefined : async () => { await uploadLogo(logoSource); setLogoSource(null); }}
                      />
                    )}
                    {galleryQueue[0] && (
                      <PhotoEditorDialog
                        key={`${galleryQueue[0].name}-${galleryQueue[0].size}-${galleryTotal - galleryQueue.length}`}
                        source={galleryQueue[0]}
                        kind="photo"
                        heading="Add catalogue photo"
                        queueLabel={galleryTotal > 1 ? `Photo ${galleryTotal - galleryQueue.length + 1} of ${galleryTotal}` : undefined}
                        onCancel={() => setGalleryQueue([])}
                        onSave={async (f) => { await addGalleryImage(f, { edited: true }); setGalleryQueue((q) => q.slice(1)); }}
                        onUseOriginal={async () => { await addGalleryImage(galleryQueue[0]); setGalleryQueue((q) => q.slice(1)); }}
                      />
                    )}
                    {cropIdx != null && form.gallery_urls[cropIdx] && (
                      <PhotoEditorDialog
                        source={form.gallery_urls[cropIdx]}
                        kind="photo"
                        heading="Edit catalogue photo"
                        onCancel={() => setCropIdx(null)}
                        onSave={async (f) => { await replaceGalleryImage(cropIdx, f); setCropIdx(null); }}
                      />
                    )}
                    <label className="text-xs text-gray-500 mb-1 block">Catalogue photos ({form.gallery_urls.length}/{GALLERY_MAX})</label>
                    <p className="mb-2 text-xs text-gray-500">
                      Shown for any activity that doesn't have its own photos (see Activities → edit → Images).
                    </p>
                    {form.gallery_urls.length > 0 && (
                      <div className="mb-2 flex flex-wrap gap-2">
                        {form.gallery_urls.map((url, i) => (
                          <div key={`${url}-${i}`} className="relative h-20 w-20 overflow-hidden rounded-lg bg-gray-100">
                            <img src={url} alt="" className="h-full w-full object-cover" />
                            <button
                              type="button"
                              aria-label="Edit photo"
                              title="Crop, adjust or resize this photo"
                              onClick={() => setCropIdx(i)}
                              className="absolute bottom-1 left-1 grid h-5 w-5 place-items-center rounded-full bg-black/60 text-white hover:bg-black/80"
                            >
                              <Crop className="h-3 w-3" />
                            </button>
                            <button
                              type="button"
                              aria-label="Remove photo"
                              onClick={() => setForm({ ...form, gallery_urls: form.gallery_urls.filter((_, j) => j !== i) })}
                              className="absolute right-1 top-1 grid h-5 w-5 place-items-center rounded-full bg-black/60 text-white hover:bg-black/80"
                            >
                              <X className="h-3 w-3" />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                    {form.gallery_urls.length < GALLERY_MAX ? (
                      <label className={cn('inline-flex cursor-pointer items-center gap-2 rounded-lg border border-gray-200 px-3 py-2 text-xs font-medium text-gray-700 hover:bg-gray-50', uploadingGallery && 'pointer-events-none opacity-60')}>
                        <Plus className="h-3.5 w-3.5" /> {uploadingGallery ? 'Uploading…' : 'Add photos'}
                        <input type="file" multiple accept="image/png,image/jpeg,image/webp" className="hidden" onChange={(e) => { const fs = e.target.files; if (fs?.length) uploadGallery(fs); }} />
                      </label>
                    ) : (
                      <p className="text-xs text-gray-400">Up to {GALLERY_MAX} photos — remove one to add another.</p>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-3 pt-2">
                  <Button onClick={saveProfile} disabled={saving} className="gradient-primary text-white rounded-xl hover:opacity-90 px-6 gap-2">
                    <Save className="w-4 h-4" /> {saving ? 'Saving…' : 'Save changes'}
                  </Button>
                  <Button variant="outline" onClick={cancelEditProfile} className="rounded-xl border-gray-300 text-gray-700 hover:bg-gray-50 gap-2">
                    <X className="w-4 h-4" /> Cancel
                  </Button>
                </div>
              </div>
            )}
            {saved && <p className="mt-3 text-sm font-medium text-green-600">Saved ✓</p>}
          </div>
        )}

        {activeTab === 'team' && (
          <div className="max-w-2xl bg-white rounded-xl border border-gray-200 p-6">
            <div className="flex items-center gap-3 mb-5">
              <div className="w-10 h-10 rounded-xl bg-green-100 flex items-center justify-center"><Users className="w-5 h-5 text-green-600" /></div>
              <div>
                <h3 className="font-semibold text-gray-900">Team members</h3>
                <p className="text-xs text-gray-500">{team.length} Team Member{team.length === 1 ? '' : 's'}</p>
              </div>
            </div>
            <div className="space-y-2 mb-5">
              {team.map((m) => {
                const isYou = m.user_id === session?.user.id;
                const prof = profiles[m.user_id];
                const email = isYou ? (session?.user.email ?? '') : (m.invited_email ?? '');
                const label = prof?.full_name || (isYou ? 'You' : m.invited_email ?? 'Member');
                const open = expandedMember === m.id;
                /* Staff edit only their own row; owners and managers edit anyone's.
                   Enforced again by RLS on provider_member_profiles (00116). */
                const canEditMember = isYou || canManage;
                /* Owner removes managers + staff; a manager removes staff only.
                   Nobody removes the owner or themselves. Re-checked server-side
                   in /api/vendor/staff/remove. */
                const canRemoveMember =
                  !isYou &&
                  m.role !== 'owner' &&
                  (isOwner || (role === 'manager' && m.role === 'staff'));
                return (
                  <div key={m.id} className="rounded-xl border border-gray-100">
                    <button
                      type="button"
                      onClick={() => setExpandedMember(open ? null : m.id)}
                      aria-expanded={open}
                      className="flex w-full items-center gap-3 rounded-xl p-3 text-left hover:bg-gray-50"
                    >
                      <div className="w-10 h-10 shrink-0 rounded-full flex items-center justify-center text-sm font-bold bg-green-300 text-green-800">
                        {(label[0] ?? '?').toUpperCase()}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="text-sm font-medium text-gray-900 truncate">{label}</div>
                        {prof?.job_title && <div className="text-xs text-gray-500 truncate">{prof.job_title}</div>}
                      </div>
                      <span className={cn('shrink-0 px-2 py-0.5 text-xs rounded-full capitalize',
                        m.role === 'owner' ? 'bg-green-300 text-green-800' : m.role === 'manager' ? 'bg-purple-300 text-purple-800' : 'bg-blue-300 text-blue-800')}>
                        {m.role}
                      </span>
                      <ChevronDown className={cn('w-4 h-4 shrink-0 text-gray-400 transition-transform', open && 'rotate-180')} />
                    </button>
                    {open && provider && (
                      <div className="px-3 pb-3">
                        <MemberDetailsPanel
                          providerId={provider.id}
                          member={m}
                          email={email}
                          profile={prof}
                          canEdit={canEditMember}
                          onSaved={refreshProfiles}
                        />
                        {canRemoveMember && (
                          <div className="mt-2">
                            <button
                              type="button"
                              onClick={() => setRemoveTarget(m)}
                              disabled={removingId === m.id}
                              className="inline-flex items-center gap-1.5 text-xs font-medium text-red-600 hover:underline disabled:opacity-50"
                            >
                              <Trash2 className="w-3 h-3" />
                              {removingId === m.id ? 'Removing…' : 'Remove from team'}
                            </button>
                            {removeErr?.id === m.id && (
                              <p className="mt-1 text-xs text-red-600">{removeErr.text}</p>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
              {!teamLoaded && <LoadingRows label="Loading team…" />}
              {teamLoaded && team.length === 0 && <div className="text-sm text-gray-400">No team members yet.</div>}
            </div>
            {isOwner ? (
              <div className="border-t border-gray-100 pt-4">
                <label className="text-xs font-medium text-gray-500 mb-2 block">Invite a team member</label>
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    type="email"
                    placeholder="name@email.com"
                    value={inviteEmail}
                    onChange={(e) => setInviteEmail(e.target.value)}
                    className="flex-1 px-3 py-2 border border-gray-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-green-300"
                  />
                  <SelectField
                    value={inviteRole}
                    onChange={(v) => setInviteRole(v as 'manager' | 'staff')}
                    aria-label="Invite role"
                    className="px-3 py-2">
                    <Opt value="staff">Staff</Opt>
                    <Opt value="manager">Manager</Opt>
                  </SelectField>
                  <button
                    onClick={inviteMember}
                    disabled={inviting || !inviteEmail.trim()}
                    className="flex items-center justify-center gap-1 px-4 py-2 bg-green-600 rounded-xl text-xs font-medium text-white disabled:opacity-50">
                    <Users className="w-3 h-3" /> {inviting ? 'Inviting…' : 'Invite'}
                  </button>
                </div>
                {inviteMsg && (
                  <p className={cn('text-xs mt-2', inviteMsg.ok ? 'text-green-600' : 'text-red-600')}>{inviteMsg.text}</p>
                )}
              </div>
            ) : (
              <p className="text-xs text-gray-400 text-center">Only the business owner can invite team members.</p>
            )}
          </div>
        )}

        {activeTab === 'compliance' && <ComplianceTab justUnsubscribed={justUnsubscribed} />}

        {activeTab === 'notifications' && <PushSettings />}

        {activeTab === 'integrations' && (
          <div className="max-w-2xl bg-white rounded-xl border border-gray-200 p-6">
            <WixIntegrationManager provider={provider} canManage={canManage} />
          </div>
        )}
      </div>

      <ConfirmDialog
        open={!!removeTarget}
        onOpenChange={(open) => { if (!open) setRemoveTarget(null); }}
        title={removeTarget ? `Remove ${profiles[removeTarget.user_id]?.full_name || removeTarget.invited_email || 'this member'} from the team?` : ''}
        description="They lose access to this business immediately."
        confirmLabel="Remove"
        loading={!!removeTarget && removingId === removeTarget.id}
        onConfirm={() => removeTarget && removeMember(removeTarget)}
      />
    </div>
  );
}

/* Settings -> Team -> a member row, expanded. Shows the five basic details:
   name / job title / phone are editable (by the member themselves, or by an
   owner/manager); email and role are read-only here — email is the login
   identity and role is changed through the owner's invite control above.
   Writes go straight to provider_member_profiles, which RLS scopes to the
   same rule as `canEdit` (00116). */
function MemberDetailsPanel({
  providerId, member, email, profile, canEdit, onSaved,
}: {
  providerId: string;
  member: Member;
  email: string;
  profile: MemberProfileLite | undefined;
  canEdit: boolean;
  onSaved: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [fullName, setFullName] = useState('');
  const [jobTitle, setJobTitle] = useState('');
  const [phone, setPhone] = useState('');
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  // The read view renders straight off `profile`; the local fields exist only
  // while editing, so seed them at the moment editing starts rather than
  // mirroring the prop with an effect.
  function startEditing() {
    setFullName(profile?.full_name ?? '');
    setJobTitle(profile?.job_title ?? '');
    setPhone(profile?.phone ?? '');
    setErr(null);
    setEditing(true);
  }

  async function save() {
    setSaving(true);
    setErr(null);
    const { error } = await supabase.from('provider_member_profiles').upsert(
      {
        provider_id: providerId,
        user_id: member.user_id,
        full_name: fullName.trim() || null,
        job_title: jobTitle.trim() || null,
        phone: phone.trim() || null,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'provider_id,user_id' }
    );
    setSaving(false);
    if (error) { setErr(error.message); return; }
    setEditing(false);
    onSaved();
  }

  const fieldCls = 'w-full px-3 py-2 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-green-300';
  const rowCls = 'flex items-baseline justify-between gap-4 py-1.5 text-sm';
  const dash = <span className="text-gray-400">—</span>;

  return (
    <div className="mt-2 rounded-xl bg-gray-50 p-4">
      {!editing ? (
        <>
          <dl className="divide-y divide-gray-100">
            <div className={rowCls}><dt className="text-gray-500">Name</dt><dd className="text-right text-gray-900">{profile?.full_name || dash}</dd></div>
            <div className={rowCls}><dt className="text-gray-500">Job title</dt><dd className="text-right text-gray-900">{profile?.job_title || dash}</dd></div>
            <div className={rowCls}><dt className="text-gray-500">Phone</dt><dd className="text-right text-gray-900">{profile?.phone || dash}</dd></div>
            <div className={rowCls}><dt className="text-gray-500">Email</dt><dd className="text-right text-gray-500 break-all">{email || dash}</dd></div>
            <div className={rowCls}><dt className="text-gray-500">Role</dt><dd className="text-right capitalize text-gray-500">{member.role}</dd></div>
          </dl>
          {canEdit && (
            <button
              type="button"
              onClick={startEditing}
              className="mt-3 inline-flex items-center gap-1.5 text-xs font-medium text-green-700 hover:underline"
            >
              <Pencil className="w-3 h-3" /> Edit details
            </button>
          )}
        </>
      ) : (
        <div className="space-y-3">
          <div>
            <label className="mb-1 block text-xs text-gray-500">Full name</label>
            <input className={fieldCls} value={fullName} onChange={(e) => setFullName(e.target.value)} />
          </div>
          <div>
            <label className="mb-1 block text-xs text-gray-500">Job title</label>
            <input className={fieldCls} value={jobTitle} onChange={(e) => setJobTitle(e.target.value)} placeholder="e.g. Lead coach" />
          </div>
          <div>
            <label className="mb-1 block text-xs text-gray-500">Contact phone</label>
            <input className={fieldCls} value={phone} onChange={(e) => setPhone(e.target.value)} />
          </div>
          <p className="text-xs text-gray-400">
            Email <span className="text-gray-500">{email || '—'}</span> and role{' '}
            <span className="capitalize text-gray-500">{member.role}</span> can’t be changed here.
          </p>
          {err && <p className="text-xs text-red-600">{err}</p>}
          <div className="flex gap-2">
            <button
              type="button"
              onClick={save}
              disabled={saving}
              className="rounded-xl bg-green-600 px-4 py-2 text-xs font-medium text-white disabled:opacity-50"
            >
              {saving ? 'Saving…' : 'Save'}
            </button>
            <button
              type="button"
              onClick={() => { setEditing(false); setErr(null); }}
              className="rounded-xl border border-gray-300 px-4 py-2 text-xs font-medium text-gray-700 hover:bg-gray-50"
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

type WixStatus = {
  connected: boolean;
  wix_site_id?: string;
  wix_api_key_preview?: string;
  updated_at?: string;
};

type WixServiceOption = {
  id: string;
  name: string;
  type: string;
  importable: boolean;
  reason: string | null;
  alreadyImported: boolean;
};

type WixEventOption = {
  // A Wix event id, or `series:<id>` for a recurring series (one activity, a session per date).
  id: string;
  name: string;
  startDate: string;
  // How many upcoming dates a recurring series has (1 for a standalone event).
  occurrences?: number;
  alreadyImported: boolean;
};

/** The "Import specific activities"/"Import specific events" pickers keep
 *  their checkbox state in memory only, so a stray refresh (or a background
 *  tab-switch reload — see the `touched` comment above) used to silently
 *  wipe out whatever a vendor had ticked before they got to "Save". This
 *  persists just the *delta* from the server baseline (added/removed ids),
 *  never a raw snapshot of selectedIds, so it can always be re-validated
 *  against a fresh fetch (see applyWixImportDraft) instead of blindly
 *  replayed — a stale delta can only ever no-op, never resurrect an id that
 *  doesn't exist any more or force one on/off a list it doesn't belong on. */
type WixImportSelectionDelta = { added: string[]; removed: string[] };

const WIX_IMPORT_DRAFT_PREFIX = 'bb:vendor:wix-import-draft';

function wixImportDraftKey(providerId: string, kind: 'services' | 'events') {
  return `${WIX_IMPORT_DRAFT_PREFIX}:${kind}:${providerId}`;
}

function computeWixImportDelta(selected: Set<string>, baseline: Set<string>): WixImportSelectionDelta {
  return {
    added: [...selected].filter((id) => !baseline.has(id)),
    removed: [...baseline].filter((id) => !selected.has(id)),
  };
}

function readWixImportDraft(providerId: string | undefined, kind: 'services' | 'events'): WixImportSelectionDelta | null {
  if (!providerId) return null;
  try {
    const raw = localStorage.getItem(wixImportDraftKey(providerId, kind));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.added) || !Array.isArray(parsed.removed)) return null;
    return {
      added: parsed.added.filter((id: unknown): id is string => typeof id === 'string'),
      removed: parsed.removed.filter((id: unknown): id is string => typeof id === 'string'),
    };
  } catch {
    return null; // corrupt JSON / storage disabled (private browsing) — fall back to server truth, never throw
  }
}

/** Best-effort only: a write that fails (storage full, disabled) just means
 *  a refresh loses the draft same as before this feature existed — never a
 *  reason to interrupt the vendor's click. An empty delta (selection back
 *  in sync with baseline) clears the key instead of storing `{added:[],
 *  removed:[]}`, so nothing lingers once there's genuinely nothing unsaved. */
function writeWixImportDraft(providerId: string | undefined, kind: 'services' | 'events', delta: WixImportSelectionDelta) {
  if (!providerId) return;
  try {
    if (delta.added.length === 0 && delta.removed.length === 0) {
      localStorage.removeItem(wixImportDraftKey(providerId, kind));
    } else {
      localStorage.setItem(wixImportDraftKey(providerId, kind), JSON.stringify(delta));
    }
  } catch {
    // best-effort — see comment above
  }
}

function clearWixImportDraft(providerId: string | undefined, kind: 'services' | 'events') {
  if (!providerId) return;
  try {
    localStorage.removeItem(wixImportDraftKey(providerId, kind));
  } catch {
    // ignore — nothing to clear if storage isn't available
  }
}

/** Re-applies a persisted draft on top of a freshly-fetched baseline.
 *  `selectableIds` is whatever the vendor could actually have ticked when
 *  the draft was written (importable services, or every fetched event) —
 *  an `added` id not in it any more (item stopped being importable, Wix
 *  account changed) is dropped rather than resurrected. A `removed` id only
 *  counts if it's still actually in the fresh baseline — otherwise it was
 *  never real to begin with (already unlinked, no longer imported) and
 *  applying it would be a no-op at best. Either way, this can only ever
 *  reproduce a choice the vendor is already allowed to make right now,
 *  never invent a new one. */
function applyWixImportDraft(baseline: Set<string>, draft: WixImportSelectionDelta | null, selectableIds: Set<string>): Set<string> {
  if (!draft) return baseline;
  const next = new Set(baseline);
  for (const id of draft.added) {
    if (selectableIds.has(id)) next.add(id);
  }
  for (const id of draft.removed) {
    if (baseline.has(id)) next.delete(id);
  }
  return next;
}

/** Small inline "copy to clipboard" control — swaps to a tick for ~1.5s. */
function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard unavailable (insecure context / denied) — no-op */
    }
  }
  return (
    <button
      type="button"
      onClick={copy}
      title={`Copy ${label}`}
      aria-label={`Copy ${label}`}
      className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-medium text-gray-500 transition-colors hover:bg-gray-100 hover:text-gray-700"
    >
      {copied ? <Check className="h-3.5 w-3.5 text-green-600" /> : <Copy className="h-3.5 w-3.5" />}
      {copied ? 'Copied' : 'Copy'}
    </button>
  );
}

/** Settings -> Integrate your Business. A vendor connects their own Wix
 *  account (API key + site ID) so their Schedule calendar, availability and
 *  bookings sync against their own Wix Bookings data instead of a shared
 *  one. The key is never sent to the browser on page load — only a masked
 *  preview — and the eye button fetches the full value on demand via a
 *  separate, explicitly-called route. */
function WixIntegrationManager({
  provider, canManage,
}: {
  provider: { id: string } | null; canManage: boolean;
}) {
  const [status, setStatus] = useState<WixStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(false);
  const [siteId, setSiteId] = useState('');
  const [apiKey, setApiKey] = useState('');
  // A background reload (a tab switch triggers a Supabase token refresh,
  // which hands this component a fresh `provider` object) must not wipe what
  // the vendor is part-way through pasting into the connect form. Once they
  // touch either field, load() leaves the inputs and `editing` alone until
  // the next successful save.
  const touched = useRef(false);
  const markTouched = () => { touched.current = true; };
  const [showKey, setShowKey] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [revealedKey, setRevealedKey] = useState<string | null>(null);
  const [revealing, setRevealing] = useState(false);
  const [syncing, setSyncing] = useState(false);

  // "Import specific events" — same shape as the services picker above, one
  // Wix app over (Events & Tickets, not Bookings).
  const [wixEvents, setWixEvents] = useState<WixEventOption[] | null>(null);
  const [eventsListLoading, setEventsListLoading] = useState(false);
  const [selectedEventIds, setSelectedEventIds] = useState<Set<string>>(new Set());
  const [baselineEventIds, setBaselineEventIds] = useState<Set<string>>(new Set());
  const [eventImportSaving, setEventImportSaving] = useState(false);
  const [eventImportError, setEventImportError] = useState<string | null>(null);
  const [eventImportNotice, setEventImportNotice] = useState<string | null>(null);
  const [eventsAppNotInstalled, setEventsAppNotInstalled] = useState(false);

  // "Import specific activities" — lets a vendor pick which Wix services
  // become activities, instead of "Sync services" bringing in everything.
  // `selectedIds` is the live checkbox state; `baselineIds` is what was
  // actually imported as of the last load — the diff between the two is
  // what "Save" sends and what drives the "you have unsaved changes" notice.
  const [wixServices, setWixServices] = useState<WixServiceOption[] | null>(null);
  const [servicesLoading, setServicesLoading] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [baselineIds, setBaselineIds] = useState<Set<string>>(new Set());
  const [importSaving, setImportSaving] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [importNotice, setImportNotice] = useState<string | null>(null);

  // A 401 here almost always means the browser's session has quietly
  // expired (long-lived tab, refresh token aged out) — "Not authenticated"
  // on its own reads like a permissions bug, so point the vendor at the fix
  // (sign out/in) and an escape hatch if that doesn't clear it up.
  //
  // Only an ApiError's message is ever shown. Those are written for a vendor
  // to read — the server's own `error` field (describeWixApiError's "check
  // both were copied from the same site", say) or apiPost's network-failure
  // wording. Anything else reaching here is a bug in this page, and its
  // message is browser text: a vendor was shown "Cannot read properties of
  // undefined (reading 'created')" on the integrations tab, which reads as
  // "your Wix connection is broken" when nothing about it was. Those get the
  // caller's own fallback, and the real error goes to the console where it
  // is actually useful.
  function describeWixError(e: unknown, fallback: string): string {
    if (e instanceof ApiError) {
      if (e.status === 401) {
        return 'Your session has expired. Please sign out and sign back in — if this keeps happening, contact support.';
      }
      return e.message || fallback;
    }
    console.error('[wix integration] unexpected error', e);
    return `${fallback}. If this keeps happening, contact support.`;
  }

  /** Reading a count straight off the response threw
   *  "Cannot read properties of undefined (reading 'created')" at a vendor,
   *  in the integrations card's error box, when a sync call came back 2xx
   *  without its `sync` field. The sync had already run at that point — only
   *  the sentence describing it blew up — so this must never be the thing
   *  that turns a completed sync into a failure. Every field is treated as
   *  optional and a missing summary degrades to "couldn't be summarised"
   *  rather than throwing. Same for summarizeEventSync below. */
  type SyncSummary = Partial<{
    created: number; updated: number; removed: number; revived: number; unlinked: number;
    skipped: { name: string; reason: string }[];
  }>;

  function summarizeSync(sync: SyncSummary | null | undefined) {
    if (!sync) return 'Synced from Wix — the result couldn’t be summarised, so check your activities below.';
    const parts = [];
    if (sync.created) parts.push(`${sync.created} new`);
    if (sync.updated) parts.push(`${sync.updated} updated`);
    if (sync.revived) parts.push(`${sync.revived} restored`);
    if (sync.removed) parts.push(`${sync.removed} removed`);
    if (sync.unlinked) parts.push(`${sync.unlinked} unlinked`);
    if (!sync.created && !sync.updated && !sync.removed && !sync.revived && !sync.unlinked) parts.push('nothing new');
    let text = `Synced from Wix: ${parts.join(', ')}.`;
    const skipped = sync.skipped ?? [];
    if (skipped.length) {
      text += ` ${skipped.length} skipped — ${skipped.map((s) => `"${s.name}" (${s.reason})`).join('; ')}.`;
    }
    return text;
  }

  async function load() {
    if (!provider) return;
    setLoading(true);
    // Cleared on every reload. This was the one writer of `error` that never
    // reset it, so a failure from any other action — a sync, a reveal —
    // stayed pinned to the integrations card indefinitely: through a
    // remount, through "Change key", through a *successful* reconnect. It is
    // why a vendor sat looking at a sync error while re-entering their
    // credentials, with the button that produced it not even on screen (it
    // only renders when connected and not editing). A stale message there
    // reads as "this connection is still broken" long after it isn't.
    setError(null);
    try {
      const s = await apiGet<WixStatus>(`/api/vendor/wix-integration?providerId=${provider.id}`);
      setStatus(s);
      setRevealedKey(null);
      // Never yank the form out from under a vendor mid-paste (see `touched`).
      if (!touched.current) {
        setEditing(!s.connected);
        setSiteId(s.wix_site_id ?? '');
      }
    } catch (e) {
      setError(describeWixError(e, 'Could not load Wix integration status'));
      // Status is unknown, not necessarily "connected" — still let a manager
      // attempt to (re)connect rather than leaving them with a dead end.
      if (!touched.current) setEditing(true);
    } finally {
      setLoading(false);
    }
  }
  // Keyed on the id, not the object: a token refresh re-creates the provider
  // object (same id) and must not re-trigger a reload that clears the inputs.
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [provider?.id]);

  async function save() {
    // Tolerate a messy paste before it ever reaches Wix: pull the UUID out
    // of a pasted dashboard URL, drop whitespace/newlines and a stray
    // "Bearer " from the key. The server re-does this, but cleaning the
    // fields here means the vendor sees exactly what will be stored.
    const cleanSite = (siteId.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)?.[0] ?? siteId.trim()).toLowerCase();
    const cleanKey = apiKey.replace(/^\s*bearer\s+/i, '').replace(/\s+/g, '');
    if (cleanSite !== siteId) setSiteId(cleanSite);
    if (cleanKey !== apiKey) setApiKey(cleanKey);
    if (!provider || !cleanSite || !cleanKey) {
      setError('Both the API key and site ID are required.');
      return;
    }
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      await apiPost<{ ok: true }>(
        '/api/vendor/wix-integration',
        { provider_id: provider.id, wix_site_id: cleanSite, wix_api_key: cleanKey }
      );
      setApiKey('');
      setShowKey(false);
      setNotice('Wix account connected. Now choose which services and events to import, using the sections below.');
      // Saved — let load() re-seed the form from the stored value.
      touched.current = false;
      await load();
    } catch (e) {
      setError(describeWixError(e, 'Could not save these credentials'));
    } finally {
      setSaving(false);
    }
  }

  async function syncServices() {
    if (!provider) return;
    setSyncing(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiPost<{ sync?: SyncSummary }>(
        '/api/vendor/wix-services-sync',
        { provider_id: provider.id }
      );
      // The route returns `{ ok: true, sync }` on every success, so a missing
      // `sync` means something other than the route answered — and that is
      // exactly the case that used to throw here. Log the whole body: the
      // shape of whatever did answer is the one piece of evidence needed to
      // explain it, and it was being thrown away.
      if (!res?.sync) console.error('[wix sync] services response had no `sync` field', res);
      // Events are a second Wix app and a second call, but a vendor thinks of
      // this as one "pull everything in from Wix" button, so it fires both.
      // Events failing shouldn't discard the services result that already
      // landed, hence the inner catch: it's reported alongside, not thrown.
      let eventsLine: string;
      try {
        const ev = await apiPost<{ sync?: EventSyncSummary }>(
          '/api/vendor/wix-events-sync',
          { provider_id: provider.id }
        );
        if (!ev?.sync) console.error('[wix sync] events response had no `sync` field', ev);
        eventsLine = summarizeEventSync(ev.sync);
        await loadWixEvents(); // picker (if open) shouldn't show stale checkboxes after a blanket sync
      } catch (e) {
        eventsLine = `Events couldn’t be synced — ${describeWixError(e, 'please try again')}`;
      }
      setNotice(`${summarizeSync(res.sync)} ${eventsLine}`);
    } catch (e) {
      setError(describeWixError(e, 'Could not sync services'));
    } finally {
      setSyncing(false);
    }
  }

  // Wix Events & Tickets — a separate app/API from Bookings (see
  // lib/wix/events-sync.ts), so it stays a second call even though "Sync
  // services" above fires both: a vendor connected for Bookings only won't
  // have the Events app installed at all, and that call reports it back
  // rather than erroring, which is why this reads as a normal outcome.
  type EventSyncSummary = Partial<{
    created: number; updated: number; removed: number; revived: number;
    ticketPricingSkipped: string[]; eventsAppNotInstalled: boolean;
  }>;

  function summarizeEventSync(sync: EventSyncSummary | null | undefined) {
    if (!sync) return 'Synced from Wix Events — the result couldn’t be summarised.';
    if (sync.eventsAppNotInstalled) {
      return 'This Wix account doesn’t have the Events & Tickets app installed, so there’s nothing to sync yet.';
    }
    const parts = [];
    if (sync.created) parts.push(`${sync.created} new`);
    if (sync.updated) parts.push(`${sync.updated} updated`);
    if (sync.revived) parts.push(`${sync.revived} restored`);
    if (sync.removed) parts.push(`${sync.removed} removed`);
    if (!sync.created && !sync.updated && !sync.removed && !sync.revived) parts.push('nothing new');
    let text = `Synced from Wix Events: ${parts.join(', ')}.`;
    const skipped = sync.ticketPricingSkipped ?? [];
    if (skipped.length) {
      text += ` Ticket pricing couldn’t be read for: ${skipped.join(', ')}.`;
    }
    return text;
  }

  async function loadWixEvents() {
    if (!provider) return;
    setEventsListLoading(true);
    setEventImportError(null);
    try {
      const res = await apiGet<{ events: WixEventOption[]; eventsAppNotInstalled: boolean }>(`/api/vendor/wix-events?providerId=${provider.id}`);
      setWixEvents(res.events);
      setEventsAppNotInstalled(res.eventsAppNotInstalled);
      const imported = new Set(res.events.filter((e) => e.alreadyImported).map((e) => e.id));
      const selectableIds = new Set(res.events.map((e) => e.id));
      const draft = readWixImportDraft(provider.id, 'events');
      const restored = applyWixImportDraft(imported, draft, selectableIds);
      setSelectedEventIds(restored);
      setBaselineEventIds(imported);
      // Re-persist so a draft that just got partially invalidated above
      // (stale ids dropped by applyWixImportDraft) doesn't keep re-offering
      // them on the next reload.
      writeWixImportDraft(provider.id, 'events', computeWixImportDelta(restored, imported));
    } catch (e) {
      setEventImportError(describeWixError(e, 'Could not load Wix events'));
    } finally {
      setEventsListLoading(false);
    }
  }

  function toggleEventSelected(id: string) {
    setEventImportNotice(null);
    setSelectedEventIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      writeWixImportDraft(provider?.id, 'events', computeWixImportDelta(next, baselineEventIds));
      return next;
    });
  }

  const hasEventSelectionChanges =
    selectedEventIds.size !== baselineEventIds.size || [...selectedEventIds].some((id) => !baselineEventIds.has(id));

  // Every fetched event is selectable (unlike services, there's no
  // `importable` gate here) — "Select all" only ever adds, on purpose: a
  // vendor who wants fewer listed still unchecks them one at a time, so
  // there's no single click that can queue up a mass-unlink. Any unlink
  // attempt on Save still goes through unlinkWixEventActivities, which
  // refuses per-event to touch one with a real, non-cancelled booking on it
  // (see saveEventImport's `protectedEvents` handling) — that's the actual
  // fail-safe for bookings, not anything this button does.
  const allEventIds = useMemo(() => new Set((wixEvents ?? []).map((e) => e.id)), [wixEvents]);
  const allEventsSelected = allEventIds.size > 0 && [...allEventIds].every((id) => selectedEventIds.has(id));

  function selectAllEvents() {
    if (allEventIds.size === 0) return;
    setEventImportNotice(null);
    setSelectedEventIds((prev) => {
      const next = new Set(prev);
      for (const id of allEventIds) next.add(id);
      writeWixImportDraft(provider?.id, 'events', computeWixImportDelta(next, baselineEventIds));
      return next;
    });
  }

  const noEventsSelected = selectedEventIds.size === 0;

  // Mirror of selectAllEvents — see the comment there: Save still routes
  // every removal through unlinkWixEventActivities, which refuses per-event
  // to touch one with a real, non-cancelled booking, so clearing every
  // checkbox in one click is no less safe than unchecking them one at a
  // time.
  function deselectAllEvents() {
    if (noEventsSelected) return;
    setEventImportNotice(null);
    const next = new Set<string>();
    writeWixImportDraft(provider?.id, 'events', computeWixImportDelta(next, baselineEventIds));
    setSelectedEventIds(next);
  }

  async function saveEventImport() {
    if (!provider || !hasEventSelectionChanges) return;
    setEventImportSaving(true);
    setEventImportError(null);
    setEventImportNotice(null);
    try {
      const res = await apiPost<{
        sync?: EventSyncSummary;
        protectedEvents?: { wixEventId: string; title: string }[];
      }>('/api/vendor/wix-events-import', { provider_id: provider.id, event_ids: Array.from(selectedEventIds) });
      let notice = summarizeEventSync(res.sync);
      const blocked = res.protectedEvents ?? [];
      if (blocked.length > 0) {
        const n = blocked.length;
        notice += ` ${blocked.map((p) => `"${p.title}"`).join(', ')} already ${n > 1 ? 'have' : 'has'} bookings, so ${n > 1 ? 'they stay' : 'it stays'} listed — contact support to remove ${n > 1 ? 'them' : 'it'}.`;
      }
      setEventImportNotice(notice);
      // Committed to the server — the persisted draft has done its job, and
      // leaving it behind would just re-offer already-saved changes as
      // "unsaved" after the reload below.
      clearWixImportDraft(provider.id, 'events');
      await loadWixEvents(); // re-checks anything that was protected, since it's still really linked
    } catch (e) {
      setEventImportError(describeWixError(e, 'Could not import the selected events'));
    } finally {
      setEventImportSaving(false);
    }
  }

  async function toggleReveal() {
    if (revealedKey) { setRevealedKey(null); return; }
    if (!provider) return;
    setRevealing(true);
    setError(null);
    try {
      const { wix_api_key } = await apiGet<{ wix_api_key: string }>(`/api/vendor/wix-integration/reveal?providerId=${provider.id}`);
      setRevealedKey(wix_api_key);
    } catch (e) {
      setError(describeWixError(e, 'Could not reveal the key'));
    } finally {
      setRevealing(false);
    }
  }

  async function loadServices() {
    if (!provider) return;
    setServicesLoading(true);
    setImportError(null);
    try {
      const res = await apiGet<{ services: WixServiceOption[] }>(`/api/vendor/wix-services?providerId=${provider.id}`);
      setWixServices(res.services);
      const imported = new Set(res.services.filter((s) => s.alreadyImported).map((s) => s.id));
      // "Added" only ever counts for something still importable (or already
      // imported) right now — a non-importable service's checkbox is
      // disabled, so it could never have ended up in a draft's `added` list
      // honestly, but this guards the same invariant if that changes later.
      const selectableIds = new Set(res.services.filter((s) => s.importable || s.alreadyImported).map((s) => s.id));
      const draft = readWixImportDraft(provider.id, 'services');
      const restored = applyWixImportDraft(imported, draft, selectableIds);
      setSelectedIds(restored);
      setBaselineIds(imported);
      writeWixImportDraft(provider.id, 'services', computeWixImportDelta(restored, imported));
    } catch (e) {
      setImportError(describeWixError(e, 'Could not load Wix services'));
    } finally {
      setServicesLoading(false);
    }
  }
  useEffect(() => {
    // Independent of the credentials card's `editing` state — this box
    // loads and stays visible purely off whether Wix is connected, so
    // clicking "Change key" doesn't yank it away.
    if (status?.connected) loadServices();
    // eslint-disable-next-line
  }, [status?.connected]);

  useEffect(() => {
    if (status?.connected) loadWixEvents();
    // eslint-disable-next-line
  }, [status?.connected]);

  function toggleSelected(id: string) {
    setImportNotice(null);
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      writeWixImportDraft(provider?.id, 'services', computeWixImportDelta(next, baselineIds));
      return next;
    });
  }

  const hasSelectionChanges =
    selectedIds.size !== baselineIds.size || [...selectedIds].some((id) => !baselineIds.has(id));

  // Only ever adds, and only among services Wix/BabyBrain will actually let
  // through (importable, or already imported) — the same reasoning as
  // selectAllEvents above: no single click here can queue up a mass-unlink,
  // and any unlink a vendor does trigger by unchecking things individually
  // still goes through wix-services-import's own unlinkWixServiceActivities,
  // which refuses per-service to touch one with a real, non-cancelled
  // booking (see saveImport's `protectedServices` handling).
  const importableServiceIds = useMemo(
    () => new Set((wixServices ?? []).filter((s) => s.importable).map((s) => s.id)),
    [wixServices]
  );
  const allServicesSelected = importableServiceIds.size > 0 && [...importableServiceIds].every((id) => selectedIds.has(id));

  function selectAllServices() {
    if (importableServiceIds.size === 0) return;
    setImportNotice(null);
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const id of importableServiceIds) next.add(id);
      writeWixImportDraft(provider?.id, 'services', computeWixImportDelta(next, baselineIds));
      return next;
    });
  }

  const noServicesSelected = selectedIds.size === 0;

  // The mirror of selectAllServices — clearing every checkbox, including
  // already-imported ones, is exactly what "unselect a service" already does
  // one at a time, just batched. The comment above selectAllServices already
  // covers why that's safe to do in one click: Save still routes every
  // removal through unlinkWixServiceActivities, which refuses per-service to
  // touch one with a real, non-cancelled booking on it.
  function deselectAllServices() {
    if (noServicesSelected) return;
    setImportNotice(null);
    const next = new Set<string>();
    writeWixImportDraft(provider?.id, 'services', computeWixImportDelta(next, baselineIds));
    setSelectedIds(next);
  }

  async function saveImport() {
    if (!provider || !hasSelectionChanges) return;
    setImportSaving(true);
    setImportError(null);
    setImportNotice(null);
    try {
      const res = await apiPost<{
        sync?: SyncSummary;
        protectedServices?: { wixServiceId: string; title: string }[];
      }>(
        '/api/vendor/wix-services-import',
        { provider_id: provider.id, service_ids: Array.from(selectedIds) }
      );
      let notice = summarizeSync(res.sync);
      // An activity a family has actually booked can't be unlinked — say so,
      // rather than letting the box quietly re-tick itself on reload. Same
      // wording as the events picker's own protected message.
      if (res.protectedServices?.length) {
        const n = res.protectedServices.length;
        notice += ` ${res.protectedServices.map((p) => `"${p.title}"`).join(', ')} already ${n > 1 ? 'have' : 'has'} bookings, so ${n > 1 ? 'they stay' : 'it stays'} listed — contact support to remove ${n > 1 ? 'them' : 'it'}.`;
      }
      setImportNotice(notice);
      clearWixImportDraft(provider.id, 'services');
      await loadServices(); // re-ticks anything that was protected, since it's still really linked
    } catch (e) {
      setImportError(describeWixError(e, 'Could not import the selected activities'));
    } finally {
      setImportSaving(false);
    }
  }

  // Credential fields get a visibly heavier border than an ordinary text
  // input — these hold a secret and a site identifier, not "just a field".
  const inputCls = 'w-full px-3.5 py-2.5 border-2 border-indigo-200 bg-indigo-50/30 rounded-lg text-sm font-mono shadow-sm transition-colors focus:outline-none focus:border-indigo-400 focus:ring-4 focus:ring-indigo-100';
  const readOnlyCls = 'w-full px-3.5 py-2.5 border-2 border-gray-200 bg-gray-50 rounded-lg text-sm font-mono text-gray-700';

  return (
    <>
      {/* Wix is the only integration built so far, so a vendor on any other
          platform otherwise has no signal that asking for theirs is an option
          — this points them at support rather than leaving them at a dead end. */}
      <p className="mb-4 rounded-lg bg-gray-50 px-3 py-2.5 text-xs text-gray-600">
        Don't see your platform here?{' '}
        <Link to="/contact" className="font-medium text-[#FA4D8D] hover:underline">Contact us</Link>{' '}
        to request the integration to be built.
      </p>

      <div className="mb-1 flex flex-col items-center gap-2 text-center sm:flex-row sm:items-center sm:gap-3 sm:text-left">
        <div className="w-10 h-10 rounded-xl bg-indigo-100 flex items-center justify-center"><Plug className="w-5 h-5 text-indigo-600" /></div>
        <div>
          <h3 className="font-semibold text-gray-900">Wix integration</h3>
          <p className="text-xs text-gray-500">Connect your own Wix account to sync availability.</p>
        </div>
      </div>

      {loading && <RainbowLoader className="mt-5 py-4" label="Loading settings" />}

      {!loading && (
        <div className="mt-5">
          {error && <div className="mb-4 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</div>}
          {notice && <div className="mb-4 rounded-lg bg-green-50 px-3 py-2 text-sm text-green-700">{notice}</div>}

          {status?.connected && !editing && (
            <WixApiKeyHelp>
            <div className="rounded-xl border border-gray-200 p-4 space-y-4">
              <div className="flex items-center gap-2">
                <span className="flex items-center gap-1.5 rounded-full bg-green-100 px-2.5 py-1 text-xs font-semibold text-green-700">
                  <CheckCircle className="w-3.5 h-3.5" /> Connected
                </span>
                {status.updated_at && (
                  <span className="text-xs text-gray-400">since {new Date(status.updated_at).toLocaleString('en-SG', { timeZone: 'Asia/Singapore', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' })}</span>
                )}
              </div>
              <div>
                <div className="mb-1 flex items-center justify-between gap-2">
                  <label className="text-xs text-gray-500">Site ID</label>
                  {status.wix_site_id && <CopyButton value={status.wix_site_id} label="Site ID" />}
                </div>
                <div className={readOnlyCls}>{status.wix_site_id}</div>
              </div>
              <div>
                <div className="mb-1 flex items-center justify-between gap-2">
                  <label className="text-xs text-gray-500">API Key</label>
                  {revealedKey && <CopyButton value={revealedKey} label="API Key" />}
                </div>
                <div className="flex items-center gap-2">
                  <div className={cn(readOnlyCls, 'flex-1 truncate')}>
                    {revealedKey ?? status.wix_api_key_preview}
                  </div>
                  {canManage && (
                    <button
                      type="button"
                      onClick={toggleReveal}
                      disabled={revealing}
                      title={revealedKey ? 'Hide key' : 'Show full key'}
                      className="flex-shrink-0 grid h-9 w-9 place-items-center rounded-lg border border-gray-200 text-gray-600 hover:bg-gray-50 disabled:opacity-50"
                    >
                      {revealedKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  )}
                </div>
              </div>
              {canManage && (
                <div className="flex flex-wrap gap-2 pt-1">
                  <Button onClick={syncServices} disabled={syncing} className="gradient-primary text-white rounded-xl hover:opacity-90 gap-2">
                    <RefreshCw className={cn('w-3.5 h-3.5', syncing && 'animate-spin')} /> {syncing ? 'Syncing…' : 'Sync services'}
                  </Button>
                  <Button variant="outline" onClick={() => { setEditing(true); setRevealedKey(null); }} className="rounded-xl border-gray-300 text-gray-700 hover:bg-gray-50 gap-2">
                    <Pencil className="w-3.5 h-3.5" /> Change key
                  </Button>
                </div>
              )}
              <p className="text-xs text-gray-400">
                Nothing is imported automatically. Pick the services and events you want on BabyBrain from the
                sections below — they land unpublished so you can review and edit them before they go live.
                “Sync services” only refreshes what you’ve already imported.
              </p>
              <WixApiKeyHelpTrigger />
            </div>
            </WixApiKeyHelp>
          )}

          {status?.connected && canManage && (
            <div className="mt-5 rounded-xl border border-gray-200 p-4 space-y-4">
              <div>
                <h4 className="text-sm font-semibold text-gray-900">Import specific activities</h4>
              </div>

              {importError && <div className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{importError}</div>}
              {importNotice && <div className="rounded-lg bg-green-50 px-3 py-2 text-sm text-green-700">{importNotice}</div>}
              {!importNotice && hasSelectionChanges && (
                <div className="rounded-lg bg-gray-100 px-3 py-2 text-sm text-gray-600">
                  The changes will reflect on Activities page
                </div>
              )}

              {servicesLoading && <RainbowLoader className="py-4" label="Loading Wix services" />}

              {!servicesLoading && wixServices && wixServices.length === 0 && (
                <p className="text-sm text-gray-400">No services found on this Wix account.</p>
              )}

              {!servicesLoading && wixServices && wixServices.length > 0 && (
                <>
                  <div className="flex justify-end gap-3">
                    <button
                      type="button"
                      onClick={deselectAllServices}
                      disabled={noServicesSelected}
                      className="text-xs font-semibold text-pink-600 hover:text-pink-700 disabled:text-gray-300 disabled:cursor-not-allowed"
                    >
                      Deselect all
                    </button>
                    <button
                      type="button"
                      onClick={selectAllServices}
                      disabled={allServicesSelected}
                      className="text-xs font-semibold text-pink-600 hover:text-pink-700 disabled:text-gray-300 disabled:cursor-not-allowed"
                    >
                      Select all
                    </button>
                  </div>
                  <div className="space-y-2 max-h-72 overflow-y-auto">
                    {wixServices.map((s) => (
                      <label
                        key={s.id}
                        className={cn(
                          'flex items-center gap-3 p-3 rounded-xl border',
                          s.alreadyImported
                            ? 'bg-green-50 border-green-100'
                            : s.importable
                              ? 'bg-gray-50 border-gray-100 cursor-pointer hover:bg-gray-100'
                              : 'bg-gray-50 border-gray-100 opacity-60 cursor-not-allowed'
                        )}
                      >
                        <input
                          type="checkbox"
                          className="h-4 w-4 flex-shrink-0 rounded border-gray-300 text-pink-500 focus:ring-pink-300"
                          checked={selectedIds.has(s.id)}
                          disabled={!s.importable}
                          onChange={() => toggleSelected(s.id)}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="text-sm font-medium text-gray-800 truncate">{s.name}</div>
                          <div className="text-xs text-gray-400">
                            {/* UNKNOWN_SERVICE_TYPE's reason already explains
                                plainly what this is — showing the raw enum
                                as a badge in front of it just repeated the
                                same jargon a second time. */}
                            {s.type === 'UNKNOWN_SERVICE_TYPE' ? s.reason : `${s.type}${s.reason ? ` — ${s.reason}` : ''}`}
                          </div>
                        </div>
                        {s.alreadyImported && (
                          <span className="flex-shrink-0 text-xs font-semibold text-green-700">Imported</span>
                        )}
                      </label>
                    ))}
                  </div>

                  <p className="text-xs text-gray-500">
                    Choose which of your activities you would like to display through BabyBrain and click save.
                  </p>

                  <Button
                    onClick={saveImport}
                    disabled={importSaving || !hasSelectionChanges}
                    className="gradient-primary text-white rounded-xl hover:opacity-90 gap-2"
                  >
                    <Save className="w-4 h-4" /> {importSaving ? 'Saving…' : 'Save'}
                  </Button>
                </>
              )}
            </div>
          )}

          {status?.connected && canManage && !eventsAppNotInstalled && (
            <div className="mt-5 rounded-xl border border-gray-200 p-4 space-y-4">
              <div>
                <h4 className="text-sm font-semibold text-gray-900">Import specific events</h4>
              </div>

              {eventImportError && <div className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{eventImportError}</div>}
              {eventImportNotice && <div className="rounded-lg bg-green-50 px-3 py-2 text-sm text-green-700">{eventImportNotice}</div>}
              {!eventImportNotice && hasEventSelectionChanges && (
                <div className="rounded-lg bg-gray-100 px-3 py-2 text-sm text-gray-600">
                  The changes will reflect on Activities page
                </div>
              )}

              {eventsListLoading && <RainbowLoader className="py-4" label="Loading Wix events" />}

              {!eventsListLoading && wixEvents && wixEvents.length === 0 && (
                <p className="text-sm text-gray-400">No upcoming events found on this Wix account.</p>
              )}

              {!eventsListLoading && wixEvents && wixEvents.length > 0 && (
                <>
                  <div className="flex justify-end gap-3">
                    <button
                      type="button"
                      onClick={deselectAllEvents}
                      disabled={noEventsSelected}
                      className="text-xs font-semibold text-pink-600 hover:text-pink-700 disabled:text-gray-300 disabled:cursor-not-allowed"
                    >
                      Deselect all
                    </button>
                    <button
                      type="button"
                      onClick={selectAllEvents}
                      disabled={allEventsSelected}
                      className="text-xs font-semibold text-pink-600 hover:text-pink-700 disabled:text-gray-300 disabled:cursor-not-allowed"
                    >
                      Select all
                    </button>
                  </div>
                  <div className="space-y-2 max-h-72 overflow-y-auto">
                    {wixEvents.map((e) => (
                      <label
                        key={e.id}
                        className={cn(
                          'flex items-center gap-3 p-3 rounded-xl border cursor-pointer',
                          e.alreadyImported ? 'bg-green-50 border-green-100' : 'bg-gray-50 border-gray-100 hover:bg-gray-100'
                        )}
                      >
                        <input
                          type="checkbox"
                          className="h-4 w-4 flex-shrink-0 rounded border-gray-300 text-pink-500 focus:ring-pink-300"
                          checked={selectedEventIds.has(e.id)}
                          onChange={() => toggleEventSelected(e.id)}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="text-sm font-medium text-gray-800 truncate">{e.name}</div>
                          <div className="text-xs text-gray-400">
                            {(e.occurrences ?? 1) > 1 ? `${e.occurrences} dates · next ` : ''}
                            {new Date(e.startDate).toLocaleDateString('en-SG', { timeZone: 'Asia/Singapore', day: 'numeric', month: 'short', year: 'numeric' })}
                          </div>
                        </div>
                        {e.alreadyImported && (
                          <span className="flex-shrink-0 text-xs font-semibold text-green-700">Imported</span>
                        )}
                      </label>
                    ))}
                  </div>

                  <p className="text-xs text-gray-500">
                    Choose which of your events you would like to display through BabyBrain and click save.
                  </p>

                  <Button
                    onClick={saveEventImport}
                    disabled={eventImportSaving || !hasEventSelectionChanges}
                    className="gradient-primary text-white rounded-xl hover:opacity-90 gap-2"
                  >
                    <Save className="w-4 h-4" /> {eventImportSaving ? 'Saving…' : 'Save'}
                  </Button>
                </>
              )}
            </div>
          )}

          {!status?.connected && !canManage && (
            <p className="text-sm text-gray-400">This business hasn't connected a Wix account yet. Ask an owner or manager to set it up.</p>
          )}

          {editing && canManage && (
            <WixApiKeyHelp>
            <div className="rounded-xl border border-gray-200 p-4 space-y-5">
              <div>
                <label className="text-sm font-semibold text-gray-800 mb-1.5 block">Wix API Key</label>
                {/* Instructions sit above the field: the vendor has to go and
                    fetch the key before there is anything to type here. */}
                <p className="mb-2 text-xs text-gray-500">
                  In your Wix dashboard: <strong>Settings → Development &amp; Integrations → Headless Settings → Manage API Key → Generate API Key → All site permissions → Generate Key</strong>. Copy this key immediately — Wix only shows it once.
                </p>
                <div className="flex items-center gap-2">
                  <input
                    type={showKey ? 'text' : 'password'}
                    className={cn(inputCls, 'flex-1')}
                    placeholder="IST.eyJra..."
                    value={apiKey}
                    onChange={(e) => { markTouched(); setApiKey(e.target.value); }}
                    autoComplete="off"
                  />
                  <button
                    type="button"
                    onClick={() => setShowKey((v) => !v)}
                    title={showKey ? 'Hide' : 'Show'}
                    className="flex-shrink-0 grid h-9 w-9 place-items-center rounded-lg border border-gray-200 text-gray-600 hover:bg-gray-50"
                  >
                    {showKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div>
                <label className="text-sm font-semibold text-gray-800 mb-1.5 block">Wix Site ID</label>
                {/* Same as the API key above: tell them where to find it before
                    they reach the field they are meant to fill in. */}
                <p className="text-xs text-gray-500">
                  Open your Wix dashboard and look at the browser's address bar — it follows this pattern:
                </p>
                <p className="mt-1 rounded-lg bg-gray-50 px-2.5 py-1.5 text-xs font-mono text-gray-700">
                  wix.com/dashboard/<span className="font-bold text-[#FA4D8D]">SITE_ID</span>/home
                </p>
                <p className="mt-1.5 mb-2 text-xs text-gray-500">
                  Copy just the <span className="font-bold text-[#FA4D8D]">SITE_ID</span> part — the segment between{' '}
                  <span className="font-mono">/dashboard/</span> and <span className="font-mono">/home</span> — and
                  paste it below.
                </p>
                <input
                  type="text"
                  className={inputCls}
                  placeholder="e.g. a240b75d-88bb-414a-bf15-01f112022e66"
                  value={siteId}
                  onChange={(e) => { markTouched(); setSiteId(e.target.value); }}
                  autoComplete="off"
                />
              </div>

              <div className="flex gap-2 pt-1">
                <Button onClick={save} disabled={saving || !siteId.trim() || !apiKey.trim()} className="gradient-primary text-white rounded-xl hover:opacity-90 px-5 gap-2">
                  <Save className="w-4 h-4" /> {saving ? 'Connecting…' : 'Save & connect'}
                </Button>
                {status?.connected && (
                  <Button variant="outline" onClick={() => { touched.current = false; setEditing(false); setApiKey(''); setSiteId(status.wix_site_id ?? ''); setError(null); }} className="rounded-xl border-gray-300 text-gray-700 hover:bg-gray-50">
                    Cancel
                  </Button>
                )}
              </div>

              <WixApiKeyHelpTrigger />
            </div>
            </WixApiKeyHelp>
          )}
        </div>
      )}
    </>
  );
}

function ReadField({ icon: Icon, label, value }: { icon: typeof MapPin; label: string; value: string }) {
  return (
    <div className="flex items-start gap-2.5">
      <Icon className="mt-0.5 h-4 w-4 flex-shrink-0 text-gray-400" />
      <div className="min-w-0">
        <div className="text-xs text-gray-400">{label}</div>
        <div className="text-sm text-gray-900 truncate">{value || <span className="text-gray-400">Not set</span>}</div>
      </div>
    </div>
  );
}

function completion(f: { business_name: string; contact_phone: string; contact_email: string; website: string; description: string }) {
  const fields = [f.business_name, f.contact_phone, f.contact_email, f.website, f.description];
  return Math.round((fields.filter(Boolean).length / fields.length) * 100);
}
