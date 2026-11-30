//! Primitivas sin bloqueo para comunicar el worker con el hilo de audio.
//!
//! * [`Spsc`]: cola lock-free de un productor y un consumidor (ring buffer con
//!   índices atómicos, capacidad potencia de 2). Sirve tanto para muestras
//!   como para punteros.
//! * [`Mailbox`]: buzón de un elemento. El worker publica el render completo de
//!   la transición (un `Box`) y el hilo de audio lo toma con un `swap` atómico:
//!   cero copias, cero locks y cero allocations en el callback.
//! * El hilo de audio **nunca libera memoria**: devuelve el `Box` consumido por
//!   una `Spsc` de retiro y el worker lo destruye.

use std::cell::UnsafeCell;
use std::mem::MaybeUninit;
use std::ptr;
use std::sync::atomic::{AtomicPtr, AtomicUsize, Ordering};
use std::sync::Arc;

/// Evita false sharing entre los índices de cabeza y cola.
#[repr(align(64))]
struct Padded(AtomicUsize);

struct Inner<T> {
    buf: Box<[UnsafeCell<MaybeUninit<T>>]>,
    mask: usize,
    head: Padded, // siguiente a leer (lo escribe el consumidor)
    tail: Padded, // siguiente a escribir (lo escribe el productor)
}

unsafe impl<T: Send> Sync for Inner<T> {}

impl<T> Drop for Inner<T> {
    fn drop(&mut self) {
        let mut h = *self.head.0.get_mut();
        let t = *self.tail.0.get_mut();
        while h != t {
            unsafe { (*self.buf[h & self.mask].get()).assume_init_drop() };
            h = h.wrapping_add(1);
        }
    }
}

pub struct Producer<T> {
    inner: Arc<Inner<T>>,
}
pub struct Consumer<T> {
    inner: Arc<Inner<T>>,
}

pub struct Spsc;

impl Spsc {
    /// Crea una cola con capacidad `cap` redondeada a potencia de 2.
    #[allow(clippy::new_ret_no_self)]
    pub fn new<T>(cap: usize) -> (Producer<T>, Consumer<T>) {
        let cap = cap.max(2).next_power_of_two();
        let buf = (0..cap).map(|_| UnsafeCell::new(MaybeUninit::uninit())).collect();
        let inner = Arc::new(Inner {
            buf,
            mask: cap - 1,
            head: Padded(AtomicUsize::new(0)),
            tail: Padded(AtomicUsize::new(0)),
        });
        (Producer { inner: inner.clone() }, Consumer { inner })
    }
}

impl<T> Producer<T> {
    pub fn push(&mut self, v: T) -> Result<(), T> {
        let i = &*self.inner;
        let t = i.tail.0.load(Ordering::Relaxed);
        let h = i.head.0.load(Ordering::Acquire);
        if t.wrapping_sub(h) > i.mask {
            return Err(v);
        }
        unsafe { (*i.buf[t & i.mask].get()).write(v) };
        i.tail.0.store(t.wrapping_add(1), Ordering::Release);
        Ok(())
    }

    pub fn free(&self) -> usize {
        let i = &*self.inner;
        i.mask + 1 - i.tail.0.load(Ordering::Relaxed).wrapping_sub(i.head.0.load(Ordering::Acquire))
    }
}

impl<T: Copy> Producer<T> {
    /// Escribe todo lo que quepa; devuelve cuántos elementos se escribieron.
    pub fn push_slice(&mut self, src: &[T]) -> usize {
        let i = &*self.inner;
        let t = i.tail.0.load(Ordering::Relaxed);
        let h = i.head.0.load(Ordering::Acquire);
        let n = src.len().min(i.mask + 1 - t.wrapping_sub(h));
        for (k, v) in src[..n].iter().enumerate() {
            unsafe { (*i.buf[t.wrapping_add(k) & i.mask].get()).write(*v) };
        }
        i.tail.0.store(t.wrapping_add(n), Ordering::Release);
        n
    }
}

impl<T> Consumer<T> {
    pub fn pop(&mut self) -> Option<T> {
        let i = &*self.inner;
        let h = i.head.0.load(Ordering::Relaxed);
        let t = i.tail.0.load(Ordering::Acquire);
        if h == t {
            return None;
        }
        let v = unsafe { (*i.buf[h & i.mask].get()).assume_init_read() };
        i.head.0.store(h.wrapping_add(1), Ordering::Release);
        Some(v)
    }

    pub fn available(&self) -> usize {
        let i = &*self.inner;
        i.tail.0.load(Ordering::Acquire).wrapping_sub(i.head.0.load(Ordering::Relaxed))
    }
}

impl<T: Copy> Consumer<T> {
    /// Lee hasta `dst.len()` elementos; devuelve cuántos leyó. Apto para el
    /// callback de audio (sin locks ni allocations).
    pub fn pop_slice(&mut self, dst: &mut [T]) -> usize {
        let i = &*self.inner;
        let h = i.head.0.load(Ordering::Relaxed);
        let t = i.tail.0.load(Ordering::Acquire);
        let n = dst.len().min(t.wrapping_sub(h));
        for (k, d) in dst[..n].iter_mut().enumerate() {
            *d = unsafe { (*i.buf[h.wrapping_add(k) & i.mask].get()).assume_init_read() };
        }
        i.head.0.store(h.wrapping_add(n), Ordering::Release);
        n
    }
}

/// Buzón de un único valor entre hilos. `put` reemplaza (y devuelve) el valor
/// anterior si nadie lo tomó; `take` es un `swap` atómico wait-free.
pub struct Mailbox<T> {
    slot: AtomicPtr<T>,
}

unsafe impl<T: Send> Send for Mailbox<T> {}
unsafe impl<T: Send> Sync for Mailbox<T> {}

impl<T> Default for Mailbox<T> {
    fn default() -> Self {
        Self { slot: AtomicPtr::new(ptr::null_mut()) }
    }
}

impl<T> Mailbox<T> {
    pub fn put(&self, v: Box<T>) -> Option<Box<T>> {
        let old = self.slot.swap(Box::into_raw(v), Ordering::AcqRel);
        (!old.is_null()).then(|| unsafe { Box::from_raw(old) })
    }

    pub fn take(&self) -> Option<Box<T>> {
        let p = self.slot.swap(ptr::null_mut(), Ordering::AcqRel);
        (!p.is_null()).then(|| unsafe { Box::from_raw(p) })
    }

    pub fn is_full(&self) -> bool {
        !self.slot.load(Ordering::Acquire).is_null()
    }
}

impl<T> Drop for Mailbox<T> {
    fn drop(&mut self) {
        drop(self.take());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn spsc_wraps_and_preserves_order() {
        let (mut p, mut c) = Spsc::new::<u32>(8);
        let mut next = 0;
        let mut expect = 0;
        for _ in 0..100 {
            while p.push(next).is_ok() {
                next += 1;
            }
            for _ in 0..5 {
                assert_eq!(c.pop(), Some(expect));
                expect += 1;
            }
        }
    }

    #[test]
    fn spsc_threads() {
        let (mut p, mut c) = Spsc::new::<f32>(1024);
        let n = 200_000;
        let t = std::thread::spawn(move || {
            let mut i = 0;
            while i < n {
                let chunk: Vec<f32> = (i..(i + 64).min(n)).map(|x| x as f32).collect();
                let w = p.push_slice(&chunk);
                i += w;
                if w == 0 {
                    std::thread::yield_now();
                }
            }
        });
        let mut got = 0usize;
        let mut buf = [0f32; 100];
        while got < n {
            let r = c.pop_slice(&mut buf);
            for (k, v) in buf[..r].iter().enumerate() {
                assert_eq!(*v, (got + k) as f32);
            }
            got += r;
        }
        t.join().unwrap();
    }

    #[test]
    fn mailbox_swap() {
        let m = Mailbox::default();
        assert!(m.take().is_none());
        assert!(m.put(Box::new(1)).is_none());
        assert_eq!(*m.put(Box::new(2)).unwrap(), 1);
        assert_eq!(*m.take().unwrap(), 2);
    }
}
