---
name: Under the lid
summary: Omni wheels, a dribbler and a kicker in a cylinder 18 cm wide and 15 cm high.
current: true
images:
  - src: ../../assets/robots/robot-chassis.jpg
    alt: An Immortals robot without its cover, showing the main PCB, wiring and omni-wheels
  - src: ../../assets/robots/trio-with-ball.jpg
    alt: Three Immortals robots with colour-marker tops next to an orange golf ball
  - src: ../../assets/robots/robot-printed-shell.jpg
    alt: An Immortals robot in a white 3D-printed shell
# From the 2023 and 2024 papers (publications.yaml).
# TODO(content pass): confirm these match today's robots; add motor power, top speed and weight.
specs:
  - { label: Computer, value: Raspberry Pi Compute Module 4 }
  - { label: Radio, value: '5 GHz Wi-Fi, about 2 ms latency at 20 m in our lab' }
  - { label: Motor control, value: 'Field-oriented, TMC4671 with a TMC6200 gate driver' }
  - { label: Motor protection, value: RP2040 that shuts off a faulty motor }
  - { label: Kicker, value: 'LT3570 flyback charger, two IGB50N60T IGBTs' }
  - { label: Battery, value: '6 cells, up from 4' }
---

The robots can move in any direction and turn at the same time. The roller at the front is the dribbler: it spins the ball back against the robot so it can drive with it. The kicker sits right behind.

The parts are the ones described in our [2023](https://ssl.robocup.org/wp-content/uploads/2023/04/2023_ETDP_Immortals_2.pdf) and [2024](https://ssl.robocup.org/wp-content/uploads/2024/04/2024_ETDP_Immortals.pdf) papers.
