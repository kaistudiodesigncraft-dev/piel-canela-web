export interface AdminCategoryRow {
  id: string;
  name: string;
  slug: string;
  short_description: string;
  icon_name: string;
  display_order: number;
  is_active: boolean;
}

export interface AdminSpecialtyRow {
  id: string;
  name: string;
  is_active: boolean;
  has_active_availability?: boolean;
}

export interface AdminProfessionalRow {
  id: string;
  specialty_id: string;
  specialty_ids?: string[];
  full_name: string;
  public_name: string | null;
  is_active: boolean;
}

export interface AdminTreatmentRow {
  id: string;
  updated_at?: string;
  category_id: string;
  specialty_id: string;
  professional_id: string | null;
  professional_ids: string[];
  requires_professional_assignment: boolean;
  name: string;
  slug: string;
  short_description: string;
  description: string;
  expectations: string[];
  characteristics: string[];
  duration_minutes: number;
  buffer_minutes: number;
  start_interval_minutes: 15 | 30 | 60;
  interval_label?: string;
  service_frequency: "weekly" | "monthly";
  monthly_weekday: number | null;
  monthly_occurrence_ordinals: number[];
  selection_mode: "simple" | "closed_combo" | "combo_with_extras";
  catalog_group?: import("@/lib/catalog-order").CatalogGroup;
  is_combo?: boolean;
  price_cents: number;
  preparation: string | null;
  contraindications: string | null;
  image_path: string | null;
  image_url: string | null;
  image_alt: string | null;
  image_focal_x: number | string;
  image_focal_y: number | string;
  is_active: boolean;
  display_order: number;
  future_booking_count: number;
  total_booking_count?: number;
  monthly_special_count?: number;
  special_versions?: import("./catalog-removal").SpecialVersion[];
  treatment_combo_count?: number;
  deletion_usage_available?: boolean;
  has_active_combo?: boolean;
  has_active_professional?: boolean;
  has_active_availability?: boolean;
  future_booking_count_available?: boolean;
}
