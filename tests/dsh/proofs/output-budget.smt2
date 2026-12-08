; The integer model of boundedOutputDefault in src/dsh/harness/factory.ts.
; In this domain the products and quarter fractions below are exactly
; representable in binary64. The effective output includes caller fallback.
(set-logic QF_LIA)
(declare-const window Int)
(declare-const cap Int)
(assert (and (<= 4 window) (<= window 2147483647) (<= 1 cap) (<= cap window)))
(define-fun safe () Bool (>= (* 4 (- window cap)) window))
(define-fun quarter () Int (div window 4))
(define-fun effective () Int (ite safe cap (ite (< quarter 32768) quarter 32768)))
(push)
; Disprove positive output, input headroom, or preserving a safe default.
(assert (or (< effective 1) (< (* 4 (- window effective)) window)
            (and safe (distinct effective cap))))
(check-sat)
(pop)
; Reproduce the historical full-window default bug.
(assert (= cap window))
(assert (= window 128000))
(assert (< (* 4 (- window cap)) window))
(check-sat)
(get-value (window cap effective))
