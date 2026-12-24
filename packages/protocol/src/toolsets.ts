/**
 * Toolsets: named tool groups (e.g. `core`, `3d`, `measure`) the `llull` CLI lists by (`llull toolsets`, `llull list <toolset>`)
 * and the UI command palette groups by. A VIEW of the registry: every command stays callable through `execute()`.
 * @invariant every registered command + exchange / FE / library / native tool belongs to exactly one toolset
 */

import { pluginToolNames } from '@core/plugins/host';
import { nativeToolNames } from './nativeTools';

export const TOOLSET_NAMES = [
  'core',
  '2d',
  '3d',
  'measure',
  'parametric',
  'assembly',
  'flight',
  'materials',
  'material-lab',
  'analysis',
  'review',
  'manufacturing',
  'fasteners',
  'aerodynamics',
  'fluids',
  'flow',
  'exchange',
  'building',
  'piping',
  'plant_structures',
  'plant_equipment',
  'plant_data',
  'plant_interop',
  'coordination',
  'electrical',
  'hvac',
  'supports',
  'spaces',
  'coordinates',
  'drawings',
  'pipestress',
  'pid',
  'civil',
  'design',
  'pmi',
  'plm',
  'scan',
  'mesh',
  'implicit',
  'environment',
  'freeform',
] as const;

export type ToolsetName = (typeof TOOLSET_NAMES)[number];

const words = (list: string): readonly string[] => list.split(' ');

const PMI_CORE_TOOLS = words(
  'set_pmi_standard add_datum_feature add_datum_target add_size_dimension add_location_dimension add_geometric_tolerance add_surface_texture add_pmi_note update_pmi delete_pmi create_saved_view update_saved_view delete_saved_view activate_saved_view list_pmi check_pmi accept_pmi_review analyze_stackup fastener_tolerance apply_pmi_set',
);

const REVIEW_CORE_TOOLS = words(
  'allow_interference delete_interference_intent set_part_grounded add_connection_group delete_connection_group set_fastener save_viewpoint list_viewpoints delete_viewpoint create_walkthrough delete_walkthrough render_walkthrough create_review_issue delete_review_issue get_viewpoint update_viewpoint apply_viewpoint set_section_box set_active_section_box delete_section_box section_box_report add_markup delete_markup add_review_comment set_issue_status review_act_payload check_review compare_to_photo export_bcf import_bcf export_bcf_viewpoint import_bcf_viewpoint create_clash_issues set_review_disposition define_colour_profile set_active_colour_profile delete_colour_profile colour_by_rule_report check_display define_material_class delete_material_class assign_material_class list_material_classes visible_entity_ids bind_data_source refresh_data_source remove_data_source snapshot_live_data set_tag_binding remove_tag_binding colour_by_live_value clear_live_colours replay_time_range clear_replay list_data_sources query_data sample_live_values',
);

const ANALYSIS_CORE_TOOLS = words(
  'check_prototype check_assembly check_mechanism check_motion_clearance check_dynamics engine_quick_check compare_to_reference check_timestep_convergence fea_mesh fea_stop fea_solve fea_export fea_import_field fea_import_results run_convergence_study am_calibrate_inherent_strain',
);

/** Core part-modelling features (07 FTR §4.1); the sheet-metal plugin adds its commands to the same toolset. */
const MANUFACTURING_CORE_TOOLS: readonly string[] = words(
  'add_hole add_tapped_hole add_external_thread add_pocket add_rib set_thread recognize_features holes_from_recognition check_machining hole_table',
);

/**
 * Tools an agent browsing one toolset looks for but that belong to another (each tool stays in exactly one toolset): listings point to them.
 * Holes, pockets and ribs are part features in most CAD tools, but here they are the 07 FTR `manufacturing` set (ENG-9).
 */
export const TOOLSET_SEE_ALSO: Partial<
  Record<ToolsetName, ReadonlyArray<{ readonly toolset: ToolsetName; readonly tools: readonly string[] }>>
> = {
  '3d': [
    { toolset: 'manufacturing', tools: words('add_hole add_tapped_hole add_external_thread add_pocket add_rib') },
    {
      toolset: 'freeform',
      tools: words('add_subdivision_solid edit_subdivision_cage edit_nurbs edit_nurbs_surface move_faces delete_faces'),
    },
  ],
};

/** Industrial piping commands: contributed by the `building` (industrial) plugin, exposed as their own small toolset. */
const PIPING_TOOLS = words('add_pipe_run add_pipe_support add_cable_tray check_pipe_supports pipe_hydraulics');

/** Core material records, properties and libraries (08 MAT, PHY-01); the material-selection plugin adds its commands to the same toolset. */
const MATERIALS_CORE_TOOLS = words(
  'create_material assign_material define_material_record set_material_property get_material get_material_allowable convert_quantity import_material_library delete_material_library resolve_material_libraries diff_material_libraries set_export_marking check_materials register_material_library ' +
    'import_texture set_material_appearance apply_appearance list_appearances set_environment clear_entity_appearance remove_texture set_appearance_rule remove_appearance_rule ' +
    'define_property_model delete_property_model evaluate_property sample_property fit_property_model check_property_models add_material_model delete_material_model define_constitutive_set check_material_models',
);

/** Tool names per toolset; `building` / `civil` / the FE part of `analysis` come from their plugins. */
export const TOOLSETS: Readonly<Record<ToolsetName, readonly string[]>> = {
  core: words(
    'describe_scene find_entities build_project check_model render_view render_realistic add_light add_camera edit_light edit_camera capture_viewport set_units load_document document_content_hash clear_document upgrade_document move_entities rotate_entity scale_entity mirror_entity duplicate_entities delete_entities array_linear array_polar group_entities ungroup_entities set_entity_name set_entity_color set_face_color align distribute stack_on set_parameter delete_parameter add_layer update_layer set_entity_layer delete_layer set_entity_style create_layer_filter delete_layer_filter set_camera fit_view kernel_info set_modeling_tolerance set_mesh_storage set_selection set_site_context clear_site_context sun_position set_site_crs clear_site_crs list_crs convert_coordinates',
  ),
  '2d': words(
    'draw_polyline draw_arc draw_rectangle draw_point draw_ellipse draw_spline hatch_region hatch_at_point edit_hatch draw_involute draw_belt_around create_sketch_plane place_on_sketch_plane project_edges_to_sketch break_sketch_link explode_polyline explode_region offset_2d trim extend fillet_2d chamfer_2d edit_vertices add_text add_dimension create_dimension_style update_dimension_style delete_dimension_style apply_dimension_style set_active_dimension_style list_dimension_styles associate_dimension dissociate_dimension check_dimensions add_image_underlay calibrate_underlay set_underlay image_to_world create_sheet create_drawing_view add_section_view add_detail_view update_drawing_view delete_drawing_view update_sheet set_viewport_layer_override delete_sheet export_sheet_svg',
  ),
  '3d': words(
    'add_box add_cylinder add_sphere add_cone add_torus add_coil add_helix add_bearing add_wedge add_pyramid extrude_profile revolve_profile sweep_profile loft_sections boolean blend_union fillet_edge chamfer_edge probe_fillet fillet_faces fillet_full_round blend_overlay shell_solid draft_faces push_pull_face split_face replace_face split_body inspect_topology inspect_faces inspect_face_triangles add_spur_gear add_internal_gear add_planetary_gearset add_bevel_gear add_bevel_gear_pair add_spline_shaft add_keyed_shaft pattern_along_path add_decal delete_decal surface_from_curves create_nurbs_curve interpolate_curve create_conic analyze_curve_curvature create_nurbs_surface surface_from_points loft_surface fill_surface trim_surface sew_surfaces thicken_surface blend_surfaces approximate_curve analyze_surface_curvature check_continuity measure_deviation analyze_draft inspect_sweep check_sweep_loft ruled_surface sweep_surface network_surface scale_nonuniform twist_body taper_body stretch_body bend_body deform_lattice deform_by_point flow_along_curve flow_on_surface deform_curve_to_curve morph_bodies analyze_deformation deform_overlay deform_jacobian_map check_deformation import_font list_fonts font_metrics text_outline unwrap_face wrap_to_face project_to_face emboss_on_face create_curve_on_face split_face_by_curves split_at_silhouette pattern_on_face add_knurl check_wrap wrap_overlay preview_emboss_on_face preview_add_knurl',
  ),
  measure: words(
    'check_blends measure_distance measure_angle measure_area measure_perimeter measure_bounding_box mass_properties geometric_validation_properties find_contacts add_measurement delete_measurement list_measurements',
  ),
  parametric: words(
    'squash_steps replay_history set_step_suppressed edit_step_params reorder_step delete_step insert_step create_configuration activate_configuration add_constraint delete_constraint update_constraint solve_constraints save_recipe instantiate_recipe',
  ),
  assembly: words(
    'create_component insert_instance link_document refresh_link set_link_override unlink_document embed_link list_links add_instance_array set_instance_array_host detach_array_instances scatter_on_surface explode_instance bill_of_materials add_joint delete_joint set_joint_value add_drive_relation delete_drive_relation evaluate_motion motion_study create_contact_set delete_contact_set drive_joint_to create_exploded_view set_active_exploded_view auto_explode delete_exploded_view animate stop_animation add_keyframe remove_keyframe clear_keyframes list_keyframes ' +
      'add_rigid_body add_body_joint add_transmission set_joint_physics add_load_schedule add_spring add_motor add_propeller add_rotor set_body_drag add_cylinder_pressure set_engine_losses add_reference_data set_gravity add_motion_profile evaluate_motion_profile check_motor_data set_motor_drive add_hydraulic_cylinder set_hydraulic_valve size_drive size_hydraulic_cylinder check_motion_truth fit_drive_parameters delete_dynamics_item set_dynamics_solver inspect_dynamics list_dynamics_loads simulate_motion plot_simulation render_motion render_animation',
  ),
  flight: words(
    'add_flight_controller define_flight_scenario add_battery add_flight_powertrain generate_aero_table set_pivot_wing_mass set_rotor_tilt estimate_endurance run_flight flight_report trim_flight linearize_flight sitl_bridge',
  ),
  get materials(): readonly string[] {
    return [...MATERIALS_CORE_TOOLS, ...pluginToolNames('materials')];
  },
  'material-lab': words('fit_material_model material_point_response export_material_cards'),
  /** Core review + display commands plus the plant display plugin's service colour schemes (plant 09 VIS). */
  get review(): readonly string[] {
    return [...REVIEW_CORE_TOOLS, ...pluginToolNames('review')];
  },
  exchange: words(
    'export_stl export_obj export_gltf export_usd import_usd export_3mf export_urdf mesh_to_solid export_step_ap242 export_iges import_iges verify_exchange_file export_code apply_code_trace import_mesh import_gltf import_dxf import_svg export_dxf export_svg export_batch import_step_exact tessellate_step export_step import_step import_dwg import_code',
  ),
  /** Core analytic checks plus the finite-element commands contributed by the installed cae plugin. */
  get analysis(): readonly string[] {
    return [...ANALYSIS_CORE_TOOLS, ...pluginToolNames('analysis'), ...nativeToolNames('analysis')];
  },
  /** GD&T / PMI commands plus the native Monte Carlo stack-up transport. */
  get pmi(): readonly string[] {
    return [...PMI_CORE_TOOLS, ...nativeToolNames('pmi')];
  },
  /** Core hole / pocket / recognition commands plus the sheet-metal plugin's commands. */
  get manufacturing(): readonly string[] {
    return [...MANUFACTURING_CORE_TOOLS, ...pluginToolNames('manufacturing')];
  },
  /** Contributed by the installed fasteners plugin. */
  get fasteners(): readonly string[] {
    return pluginToolNames('fasteners');
  },
  /** Contributed by the installed aerodynamics plugin (atmosphere, airfoils, wings, drag, cycling) + the native vortex-lattice transport. */
  get aerodynamics(): readonly string[] {
    return [...pluginToolNames('aerodynamics'), ...nativeToolNames('aerodynamics')];
  },
  /** Contributed by the installed fluids plugin (compressible flow, rocket nozzles). */
  get fluids(): readonly string[] {
    return pluginToolNames('fluids');
  },
  /** Contributed by the installed cfd plugin (flow cases, geometry preparation, checks, records) + the native transports `cfd_solve`, `cfd_stop`, `cfd_probe`, `cfd_slice`, `cfd_streamlines`, `cfd_render`; palette group "Flow". */
  get flow(): readonly string[] {
    return [...pluginToolNames('flow'), ...nativeToolNames('flow')];
  },
  /** Contributed by the installed building + industrial plugins. */
  get building(): readonly string[] {
    return pluginToolNames('building').filter((name) => !PIPING_TOOLS.includes(name));
  },
  /** Direct and freeform editing (04 DIR): subdivision cages (creation, sculpting, creases, symmetry, topology tools, queries, conversion to NURBS), NURBS pole / point editing and exact face moves / deletion on B-reps. */
  freeform: words(
    'add_subdivision_solid edit_subdivision_cage set_cage_crease set_cage_symmetry extrude_cage_faces inset_cage_faces loop_cut_cage bridge_cage_faces bevel_cage_edges delete_cage_faces fill_cage_hole weld_cage_vertices slide_cage_edges select_cage_elements evaluate_subdivision check_subdivision subdivision_to_nurbs edit_nurbs edit_nurbs_surface inspect_nurbs check_surface_quality move_faces delete_faces',
  ),
  /** Industrial pipe runs, supports, cable trays and hydraulics (industrial plugin) plus the plant piping plugin (02 RTE). */
  get piping(): readonly string[] {
    return [
      ...pluginToolNames('building').filter((name) => PIPING_TOOLS.includes(name)),
      ...pluginToolNames('piping'),
      ...nativeToolNames('piping'),
    ];
  },
  /** Plant structures and access (06 STA): access rules and `check_access`, contributed by the installed plantStructures plugin. */
  get plant_structures(): readonly string[] {
    return pluginToolNames('plant_structures');
  },
  /** Plant process equipment (03 EQP): contributed by the installed plant-equipment plugin. */
  get plant_equipment(): readonly string[] {
    return pluginToolNames('plant_equipment');
  },
  /** Plant data (08 DAT): hierarchy, classes, tags, typed properties and the data check, contributed by the installed plant-data plugin. */
  get plant_data(): readonly string[] {
    return pluginToolNames('plant_data');
  },
  /** Smart 3D interop (11 S3D): target profile, mapping tables, pre-export checks and the S3D exporters, contributed by the s3d-interop plugin. */
  get plant_interop(): readonly string[] {
    return pluginToolNames('plant_interop');
  },
  /** Model coordination (systems 03 SVC, gap 12 S3P-M1): object status and lock, To Do List, integrity check and repair, contributed by the coordination plugin. */
  get coordination(): readonly string[] {
    return pluginToolNames('coordination');
  },
  /** Cable containment and cabling (systems 02 ELC, gap 12 S3P-M3): specs, runs, tiers, cables, routing, checks, schedules, contributed by the electrical plugin. */
  get electrical(): readonly string[] {
    return pluginToolNames('electrical');
  },
  /** HVAC air distribution (systems 01 HVC, gap 12 S3P-M4): specs, systems, ducts, components, terminals, sizing, pressure drop, checks, takeoff, contributed by the hvac plugin. */
  get hvac(): readonly string[] {
    return pluginToolNames('hvac');
  },
  /** Designed pipe supports (systems 03 SVC, gap 12 S3P-M5): catalogues, assemblies, rule placement, loads, capacity, BOM, drawings, contributed by the supports plugin. */
  get supports(): readonly string[] {
    return pluginToolNames('supports');
  },
  /** Spaces (gap 12 S3P-M6): named volumes, attached maintenance / escape spaces, keep-out and Ex-rating checks, contributed by the spaces plugin. */
  get spaces(): readonly string[] {
    return pluginToolNames('spaces');
  },
  /** Coordinate systems, elevation planes and radial grids (gap 12 S3P-M6), contributed by the coordinates plugin. */
  get coordinates(): readonly string[] {
    return pluginToolNames('coordinates');
  },
  /** Drawings by volume / query (gap 12 S3P-M7): view styles, label rules, refresh / update with revision clouds, key plan, SVG / DXF export, contributed by the drawings plugin. */
  get drawings(): readonly string[] {
    return pluginToolNames('drawings');
  },
  /** Pipe stress and flexibility (07 PST): closed-form quick checks, contributed by the pipeStress plugin. */
  get pipestress(): readonly string[] {
    return pluginToolNames('pipestress');
  },
  /** P&ID schematics (04 PID): contributed by the installed pid plugin (M1 data model, M2 import and report, M3 authoring). */
  get pid(): readonly string[] {
    return pluginToolNames('pid');
  },
  /** Contributed by the installed civil (site / terrain / roads / drainage) plugin. */
  get civil(): readonly string[] {
    return pluginToolNames('civil');
  },
  /** Contributed by the installed PLM plugin (revisions, release, change control, effectivity, traceability). */
  get plm(): readonly string[] {
    return pluginToolNames('plm');
  },
  /** Contributed by the installed design-language plugin (`.lld`). */
  get design(): readonly string[] {
    return pluginToolNames('design');
  },
  /** Triangle-mesh modelling (07 MSH): file import, analyze / check, hull, Minkowski, offset, hollow, wrap, subdivision. */
  get mesh(): readonly string[] {
    return [
      ...words(
        'import_mesh_file analyze_mesh check_mesh convex_hull minkowski_sum offset_mesh hollow_mesh repair_mesh subdivide_mesh fill_mesh_holes decimate_mesh remesh_mesh smooth_mesh cut_mesh segment_mesh mesh_to_brep sculpt_mesh shrinkwrap_mesh displace_mesh add_grid_mesh add_icosphere_mesh attach_mesh_asset quad_remesh fit_subdivision_to_mesh fit_surface_to_mesh',
      ),
      ...nativeToolNames('mesh'),
    ];
  },
  /** Implicit / field modelling and lattices (05 IMP): contributed by the installed implicit plugin. */
  get implicit(): readonly string[] {
    return pluginToolNames('implicit');
  },
  /** Space environment (PHY-14): moisture uptake, outgassing screening, atomic-oxygen erosion; contributed by the installed environment plugin. */
  get environment(): readonly string[] {
    return pluginToolNames('environment');
  },
  /** Point clouds (plant 10): the host transport `scan_import` plus the installed scan plugin's commands. */
  get scan(): readonly string[] {
    return [...nativeToolNames('scan'), ...pluginToolNames('scan')];
  },
};

export function isToolsetName(value: string): value is ToolsetName {
  return (TOOLSET_NAMES as readonly string[]).includes(value);
}

/** The toolset a tool belongs to, or `undefined` for a tool no toolset lists. */
export function toolsetOf(toolName: string): ToolsetName | undefined {
  return TOOLSET_NAMES.find((toolset) => TOOLSETS[toolset].includes(toolName));
}
