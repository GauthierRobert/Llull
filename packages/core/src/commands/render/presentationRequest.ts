/** The look of one presentation render (VIZ1-a): which entities take the accent colour, which keep their own, whether contact shadows are drawn. */
export interface PresentationRequest {
  readonly accentIds: ReadonlySet<string>;
  readonly accentColor: string;
  /** Entities with an explicit appearance (`set_material_appearance` / `apply_appearance`): their base colour is kept. */
  readonly keepColourIds: ReadonlySet<string>;
  readonly contactShadow: boolean;
}
