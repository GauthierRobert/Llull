//! Per-element shell time histories (PHY-19 EXP-TH-c): `kind: element` records, for a list of the shells of one shell part, the through-thickness
//! state of each listed shell at the sampled state (element local axes, analysis units). Element ids are 0-based indices into the part's shells,
//! in mesh order. Values are laid out element after element: `components` = listed shells × the per-element count of the quantity.
//! Element local axes (corotational): e3 = unit((x3−x1)×(x4−x2)), e1 = the edge 1→2 projected on the plane normal to e3, e2 = e3×e1; the bottom face is
//! −e3 and the top face +e3. Bending sign: M = −Σ w z σ, so tension at the top face (+e3) gives a NEGATIVE moment (positive curvature rate
//! ω_y = κ̇ x about e2 gives M11 < 0).
//! - `membrane_force`: `[N11, N22, N12]` per unit width, `Σ w σ` (3 per element).
//! - `bending_moment`: `[M11, M22, M12]` per unit width, `−Σ w z σ` (3 per element).
//! - `von_mises`: bottom skin (`−t/2`), the thickness points bottom to top, top skin (`+t/2`): points + 2 per element; a skin is the elastic linear
//!   extrapolation of the two outermost points, as in the part extremes (not capped at the flow stress).
//! - `plastic_strain`: at the thickness points, bottom to top (points per element).

use crate::history::Quantity;
use crate::model::Model;
use crate::shells::Shells;

/// Most shells one request may list.
pub const MAX_ELEMENTS: usize = 16;

/// Whether `quantity` is one of the per-element quantities.
pub fn is_element_quantity(quantity: Quantity) -> bool {
    matches!(quantity, Quantity::ElementMembrane | Quantity::ElementBending | Quantity::ElementVonMises | Quantity::ElementPlasticStrain)
}

/// Numbers one listed shell contributes to a sample of `quantity` (`points` = Gauss points through the thickness).
pub fn per_element(quantity: Quantity, points: usize) -> usize {
    match quantity {
        Quantity::ElementMembrane | Quantity::ElementBending => 3,
        Quantity::ElementVonMises => points + 2,
        _ => points,
    }
}

/// Global shell indices of the part's shells `local` (indices among the part's shells).
pub fn global_shells(part_of: &[u32], solids: usize, part: u32, local: &[usize]) -> Vec<usize> {
    let members: Vec<usize> = (0..part_of.len() - solids).filter(|&s| part_of[solids + s] == part).collect();
    local.iter().filter_map(|&k| members.get(k).copied()).collect()
}

/// The sample of `quantity` over the shells `listed` (global indices), element after element.
pub fn sample(set: &Shells, listed: &[usize], quantity: Quantity) -> Vec<f64> {
    listed
        .iter()
        .flat_map(|&s| match quantity {
            Quantity::ElementMembrane => set.resultants(s).0.to_vec(),
            Quantity::ElementBending => set.resultants(s).1.to_vec(),
            Quantity::ElementVonMises => set.von_mises_profile(s),
            _ => set.plastic_profile(s),
        })
        .collect()
}

/// Why the listed shells of `part` are not recordable in `model`, if they are not.
pub fn problem(model: &Model, part: u32, listed: &[usize]) -> Option<&'static str> {
    let solids = model.hex_count() + model.tet_count();
    let in_part = |k: usize| model.element_part.get(k).copied().unwrap_or(0) == part;
    let shells = (solids..model.element_count()).filter(|&k| in_part(k)).count();
    if (0..solids).any(in_part) || shells == 0 {
        return Some("element histories need a part meshed as shells");
    }
    if listed.is_empty() || listed.len() > MAX_ELEMENTS {
        return Some("list between 1 and 16 elements");
    }
    if listed.iter().any(|&k| k >= shells) {
        return Some("an element index is outside the part's shells");
    }
    if listed.iter().enumerate().any(|(k, element)| listed[..k].contains(element)) {
        return Some("an element is listed twice");
    }
    None
}
