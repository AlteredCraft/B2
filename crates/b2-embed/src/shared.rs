//! One loaded model behind many vaults.

use crate::LocalEmbedder;
use b2_core::embed::Embedder;
use std::rc::Rc;

/// One loaded model serving every vault a process opens, instead of a load per vault:
/// the eval's throwaway vaults, and `b2 serve`'s vault per request.
///
/// Forwards every [`Embedder`] method, including the defaults `LocalEmbedder` overrides: a
/// method added to the trait must be forwarded here too, or the default silently runs.
#[derive(Clone)]
pub struct SharedEmbedder(Rc<LocalEmbedder>);

impl SharedEmbedder {
    pub fn new(model: LocalEmbedder) -> Self {
        Self(Rc::new(model))
    }
}

impl Embedder for SharedEmbedder {
    fn model_id(&self) -> &str {
        self.0.model_id()
    }
    fn dim(&self) -> usize {
        self.0.dim()
    }
    fn embed(&self, text: &str) -> b2_core::Result<Vec<f32>> {
        self.0.embed(text)
    }
    fn embed_query(&self, text: &str) -> b2_core::Result<Vec<f32>> {
        self.0.embed_query(text)
    }
    fn embed_batch(&self, texts: &[&str]) -> b2_core::Result<Vec<Vec<f32>>> {
        self.0.embed_batch(texts)
    }
}
