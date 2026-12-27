//! Our simulator and our stack in a browser: one match on virtual time, which the page steps, draws and
//! changes. Everything goes through the code that plays: camera packets, vision, referee and both AIs.
//!
//! There is no `wasm-bindgen`. After [`step`] the page reads what happened from the floats at [`out`].

use std::cell::{Cell, RefCell};

use base::ids::{RobotId, TeamColor};
use base::msg::shell::Operator;
use base::msg::{Commands, Feedback};
use base::time::{Duration, Timestamp};
use base::{Angle, Vec2};
use jobs::Jobs;
use proto::Message as _;
use proto::referee::{Command, Stage};
use record::item::{Body, Shape, Sites, decode};
use sim::adapter::{Event, Input, Output, Sim};
use sim::{SimConfig, World as SimWorld};
use sim_net::datagrams::{self, Datagrams};
use tyr::headless::referee_packet;
use tyr::modules::Modules;
use tyr::pipeline::{
    Perception, SILENCE, Team, TeamInput, TeamOutput, World, perception_packet, perception_step, team_step,
};
use tyr::safety::check_at_link;
use tyr::shell_cfg::Cfg;
use tyr::simdrive::{START, line_up};
use tyr::streams::Source;

const PERIOD: Duration = Duration::from_millis(10);
const REFEREE_INTERVAL: Duration = Duration::from_millis(25);
/// Robots, balls and anything else the page may ask for stay inside the boards.
const LIMIT: Vec2 = Vec2::new(6250.0, 4750.0);

/// What the referee is waiting for.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Phase {
    Running,
    /// The ball goes to a place, everybody gets away from it, and then the game restarts.
    Stopped { until: Timestamp, then: Restart },
    /// Teams line up for the kickoff.
    Kickoff { until: Timestamp },
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Restart {
    Kickoff(TeamColor),
    FreeKick(TeamColor),
    Force,
}

/// A small referee. It knows goals, balls that leave the field and games that are stuck, and no fouls.
/// It puts the ball in its place by hand, which robots do in a real match.
struct Referee {
    phase: Phase,
    command: Command,
    counter: u32,
    since: Timestamp,
    next: Timestamp,
    score: [u32; 2],
    touched: TeamColor,
    moved: (Timestamp, Vec2),
    bytes: Vec<u8>,
}

impl Referee {
    fn order(&mut self, command: Command, now: Timestamp) {
        self.command = command;
        self.counter += 1;
        self.since = now;
        self.next = now;
    }

    fn stop(&mut self, sim: &mut Sim, ball: Vec2, then: Restart, now: Timestamp) {
        sim.place_ball(ball, Vec2::ZERO);
        self.phase = Phase::Stopped { until: now + Duration::from_millis(2500), then };
        self.order(Command::Stop, now);
    }

    fn watch(&mut self, sim: &mut Sim, events: &[Event], now: Timestamp) {
        let of = |team, yellow, blue| if team == TeamColor::Yellow { yellow } else { blue };
        let ball = sim.truth().ball.position.truncate();
        for event in events {
            if let Event::Touch { team, .. } | Event::Kick { team, .. } = *event {
                self.touched = team;
            }
        }
        match self.phase {
            Phase::Running => {
                for event in events {
                    match *event {
                        Event::Goal { conceding } => {
                            self.score[1 - conceding.index()] += 1;
                            return self.stop(sim, Vec2::ZERO, Restart::Kickoff(conceding), now);
                        }
                        Event::BallLeftField => {
                            // A metre from the goal line for the defence, and the corner for the attack.
                            let other = if self.touched == TeamColor::Yellow { TeamColor::Blue } else { TeamColor::Yellow };
                            let over_goal_line = ball.x.abs() > 6000.0;
                            let own_end = (ball.x < 0.0) == (other == TeamColor::Blue);
                            let x = if over_goal_line && own_end { 5000.0 } else { 5800.0 };
                            let place = Vec2::new(
                                if over_goal_line { x * ball.x.signum() } else { ball.x.clamp(-5800.0, 5800.0) },
                                4300.0 * ball.y.signum(),
                            );
                            return self.stop(sim, place, Restart::FreeKick(other), now);
                        }
                        _ => {}
                    }
                }
                if self.moved.1.distance(ball) > 150.0 {
                    self.moved = (now, ball);
                } else if now - self.moved.0 > Duration::from_secs(8) {
                    self.moved = (now, ball);
                    let place = Vec2::new(ball.x.clamp(-3900.0, 3900.0), ball.y);
                    self.stop(sim, place, Restart::Force, now);
                }
            }
            Phase::Stopped { until, then } if now >= until => {
                self.moved = (now, ball);
                match then {
                    Restart::Kickoff(team) => {
                        self.phase = Phase::Kickoff { until: now + Duration::from_millis(3000) };
                        self.order(of(team, Command::PrepareKickoffYellow, Command::PrepareKickoffBlue), now);
                    }
                    Restart::FreeKick(team) => {
                        self.phase = Phase::Running;
                        self.order(of(team, Command::DirectFreeYellow, Command::DirectFreeBlue), now);
                    }
                    Restart::Force => {
                        self.phase = Phase::Running;
                        self.order(Command::ForceStart, now);
                    }
                }
            }
            Phase::Kickoff { until } if now >= until => {
                self.moved = (now, ball);
                self.phase = Phase::Running;
                self.order(Command::NormalStart, now);
            }
            _ => {}
        }
    }

    fn packet(&mut self) -> (Timestamp, &[u8]) {
        let now = self.next;
        let mut packet = referee_packet(self.command, Stage::NormalFirstHalf, self.counter, self.since, now);
        packet.yellow.score = self.score[0];
        packet.blue.score = self.score[1];
        self.next = now + REFEREE_INTERVAL;
        self.bytes.clear();
        packet.encode(&mut self.bytes).expect("a vector grows as needed");
        (now, &self.bytes)
    }
}

struct Match {
    cfg: Cfg,
    sim: Sim,
    perception: Perception,
    world: World,
    teams: [(Team, TeamOutput); 2],
    commands: [Commands; 2],
    jobs: Jobs,
    now: Timestamp,
    silent_at: Timestamp,
    referee: Referee,
    sim_out: Output,
    vision: Datagrams,
    sites: Sites,
    /// Call sites that drew something, in the order the page knows them by.
    known: Vec<u32>,
    names: String,
    out: Vec<f32>,
}

thread_local! {
    static SESSION: Cell<u32> = const { Cell::new(0) };
    static MATCH: RefCell<Option<Match>> = const { RefCell::new(None) };
}

fn with<R>(f: impl FnOnce(&mut Match) -> R) -> R {
    MATCH.with_borrow_mut(|game| f(game.as_mut().expect("`start` comes first")))
}

fn team(index: u32) -> TeamColor {
    TeamColor::BOTH[(index & 1) as usize]
}

/// A new match with `robots` on each side.
#[unsafe(no_mangle)]
pub extern "C" fn start(seed: u32, robots: u32) {
    let mut cfg = Cfg::default();
    cfg.shell.seed = seed;
    let config = SimConfig { seed: seed.into(), initial_robots_per_team: 0, ..SimConfig::default() };
    let mut sim = Sim::new(SimWorld::new(config, sim::field::Division::A), START);
    sim.place_ball(Vec2::ZERO, Vec2::ZERO);
    let placed = line_up(base::field::Division::A, robots.min(11) as u8);
    for (team, robots) in TeamColor::BOTH.into_iter().zip(&placed) {
        for (id, robot) in robots.iter() {
            sim.place_robot(team, id, robot.position, robot.angle);
        }
    }
    let first = if seed % 2 == 0 { TeamColor::Blue } else { TeamColor::Yellow };
    let mut game = Match {
        cfg,
        sim,
        perception: Perception::new(None, Modules::Real),
        world: World::default(),
        teams: TeamColor::BOTH.map(|team| (Team::new(team, None, Modules::Real), TeamOutput::default())),
        commands: TeamColor::BOTH.map(|team| Commands { team, ..Commands::default() }),
        jobs: Jobs::inline(),
        now: START,
        silent_at: START + SILENCE,
        referee: Referee {
            phase: Phase::Stopped { until: START + Duration::from_millis(500), then: Restart::Kickoff(first) },
            command: Command::Stop,
            counter: 0,
            since: START,
            next: START,
            score: [0; 2],
            touched: first,
            moved: (START, Vec2::ZERO),
            bytes: vec![],
        },
        sim_out: Output::default(),
        vision: Datagrams::default(),
        sites: Sites::default(),
        known: vec![],
        names: String::new(),
        out: vec![],
    };
    // Call sites describe themselves once per session, and this match has not heard of any.
    let session = SESSION.get() + 1;
    SESSION.set(session);
    for (team, _) in &mut game.teams {
        team.debug.session = session;
    }
    MATCH.set(Some(game));
}

/// Plays the next 10 ms.
#[unsafe(no_mangle)]
pub extern "C" fn step() {
    with(|game| {
        game.advance();
        game.write();
    });
}

/// Where the floats of the last step begin. [`out_len`] is how many.
#[unsafe(no_mangle)]
pub extern "C" fn out() -> *const f32 {
    with(|game| game.out.as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn out_len() -> usize {
    with(|game| game.out.len())
}

/// The call sites in the order of their numbers, as lines of `file:line`.
#[unsafe(no_mangle)]
pub extern "C" fn sites() -> *const u8 {
    with(|game| game.names.as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn sites_len() -> usize {
    with(|game| game.names.len())
}

/// Puts the ball somewhere, rolling at a speed in mm/s.
#[unsafe(no_mangle)]
pub extern "C" fn put_ball(x: f32, y: f32, vx: f32, vy: f32) {
    with(|game| {
        let at = Vec2::new(x, y).clamp(-LIMIT, LIMIT);
        game.sim.place_ball(at, Vec2::new(vx, vy).clamp_length_max(6500.0));
        game.referee.moved = (game.now, at);
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn put_robot(color: u32, id: u32, x: f32, y: f32) {
    with(|game| {
        let Some(id) = RobotId::new(id) else { return };
        let color = team(color);
        let truth = game.sim.truth();
        let angle = truth.robots[color.index()].get(id).map_or(Angle::default(), |robot| robot.angle);
        game.sim.place_robot(color, id, Vec2::new(x, y).clamp(-LIMIT, LIMIT), angle);
    });
}

#[unsafe(no_mangle)]
pub extern "C" fn remove_robot(color: u32, id: u32) {
    with(|game| {
        if let Some(id) = RobotId::new(id) {
            game.sim.remove_robot(team(color), id);
        }
    });
}

impl Match {
    fn advance(&mut self) {
        let now = self.now + PERIOD;
        self.now = now;
        let input = Input { until: now, commands: &self.commands };
        datagrams::step(
            &mut self.sim,
            &input,
            &datagrams::link(&self.cfg.link),
            &mut self.sim_out,
            &mut self.vision,
        );
        self.referee.watch(&mut self.sim, &self.sim_out.events, now);
        self.perceive();
        for i in 0..2 {
            let (team, out) = &mut self.teams[i];
            let operator = Operator::playing(team.color);
            let feedback: Feedback = self.sim_out.feedback[i];
            let input = TeamInput {
                start: now,
                now,
                world: self.world.seen(),
                operator: &operator,
                feedback: &feedback,
                cfg: &self.cfg,
                config_version: 1,
            };
            team_step(team, &input, &mut self.jobs, out);
            self.sites.add(team.debug.sites());
            team.debug.forget_sites();
            self.commands[i] =
                check_at_link(&out.arbitrated.commands, operator.latch, now, &self.cfg.shell.safety);
        }
    }

    /// As `tyr::simdrive` does it: once for each moment at which packets arrived.
    fn perceive(&mut self) {
        let mut frames = self.vision.iter().peekable();
        loop {
            let frame = frames.peek().map_or(Timestamp::MAX, |&(arrival, _)| arrival);
            let at = self.silent_at.min(frame).min(self.referee.next);
            if at > self.now {
                return;
            }
            while let Some((arrival, bytes)) = frames.next_if(|&(arrival, _)| arrival <= at) {
                perception_packet(&mut self.perception, Source::Vision, arrival, bytes, None);
            }
            while self.referee.next <= at {
                let (arrival, bytes) = self.referee.packet();
                perception_packet(&mut self.perception, Source::Referee, arrival, bytes, None);
            }
            let _ = perception_step(&mut self.perception, at, at, &self.cfg, 1, &mut self.world);
            self.perception.debug.vision.forget_sites();
            self.perception.debug.referee.forget_sites();
            self.world.published = Some(at);
            self.silent_at = at + SILENCE;
        }
    }

    /// What the page draws. The layout is read by `read()` in the page.
    fn write(&mut self) {
        let out = &mut self.out;
        out.clear();
        let truth = self.sim.truth();
        let frame = &self.world.frame;
        let phase = match self.referee.phase {
            Phase::Running if self.referee.command == Command::DirectFreeYellow => 4.0,
            Phase::Running if self.referee.command == Command::DirectFreeBlue => 5.0,
            Phase::Running => 0.0,
            Phase::Stopped { .. } => 1.0,
            Phase::Kickoff { .. } if self.referee.command == Command::PrepareKickoffYellow => 2.0,
            Phase::Kickoff { .. } => 3.0,
        };
        out.extend([
            (self.now - START).as_secs_f32(),
            self.referee.score[0] as f32,
            self.referee.score[1] as f32,
            phase,
            truth.ball.position.x,
            truth.ball.position.y,
            truth.ball.position.z,
        ]);

        for i in 0..2 {
            for id in RobotId::all().take(11) {
                let robot = truth.robots[i].get(id);
                let seen = frame.robots[i].get(id);
                let role = self.teams[i].1.roles.as_ref().and_then(|roles| roles.robots.get(id));
                let [mut kind, mut slot] = [-1.0, 0.0];
                if let Some(role) = role {
                    let key = role.key();
                    (kind, slot) = (key.kind as u8 as f32, f32::from(key.slot));
                }
                match robot {
                    Some(r) => out.extend([1.0, r.position.x, r.position.y, r.angle.rad(), r.velocity.x, r.velocity.y]),
                    None => out.extend([0.0; 6]),
                }
                match seen {
                    Some(r) => out.extend([1.0, r.position.x, r.position.y, r.angle.rad(), r.velocity.x, r.velocity.y]),
                    None => out.extend([0.0; 6]),
                }
                out.extend([kind, slot]);
            }
        }

        // Where our software thinks the ball is now, and where it goes in the next two seconds. The newest
        // picture of the cameras is older than now.
        match &frame.ball {
            Some(ball) => {
                out.push(21.0);
                let age = self.now - frame.time;
                for i in 0..21 {
                    let ahead = age + Duration::from_millis(100) * i;
                    let at = base::ball::predict(ball, &frame.ball_model, ahead).position;
                    out.extend([at.x, at.y, at.z]);
                }
            }
            None => out.push(0.0),
        }

        // What the cameras reported in this step.
        let count = out.len();
        out.push(0.0);
        for (_, bytes) in self.vision.iter() {
            let Some(seen) = proto::vision::decode(bytes).ok().and_then(|packet| packet.detection) else { continue };
            let camera = seen.camera_id as f32;
            let balls = seen.balls.iter().map(|ball| [camera, 0.0, ball.x, ball.y, 0.0, -1.0]);
            let robots = [&seen.robots_yellow, &seen.robots_blue].into_iter().zip([1.0, 2.0]).flat_map(|(team, kind)| {
                team.iter().map(move |r| [camera, kind, r.x, r.y, r.orientation.unwrap_or(0.0), r.robot_id.map_or(-1.0, |id| id as f32)])
            });
            for row in balls.chain(robots) {
                out.extend(row);
                out[count] += 1.0;
            }
        }

        // Everything the two AIs drew, each with the line of code that did.
        for (i, (team, _)) in self.teams.iter().enumerate() {
            for item in decode(team.debug.as_bytes()) {
                let Body::Draw { style, shape } = item.body else { continue };
                let site = match self.known.iter().position(|&site| site == item.site) {
                    Some(site) => site,
                    None => {
                        let Some(site) = self.sites.get(item.site) else { continue };
                        self.names.push_str(&format!("{}:{}\n", site.file, site.line));
                        self.known.push(item.site);
                        self.known.len() - 1
                    }
                };
                let rgba = |c: record::Color| u32::from_be_bytes([0, c.r, c.g, c.b]) as f32;
                out.extend([
                    i as f32,
                    site as f32,
                    rgba(style.fill),
                    f32::from(style.fill.a) / 255.0,
                    rgba(style.stroke),
                    f32::from(style.stroke.a) / 255.0,
                    style.width,
                ]);
                match shape {
                    Shape::Point { at } => out.extend([0.0, 2.0, at.x, at.y]),
                    Shape::Segment { from, to } => out.extend([1.0, 4.0, from.x, from.y, to.x, to.y]),
                    Shape::Arrow { from, to } => out.extend([2.0, 4.0, from.x, from.y, to.x, to.y]),
                    Shape::Circle { center, radius } => out.extend([3.0, 3.0, center.x, center.y, radius]),
                    Shape::Rectangle { min, max } => out.extend([4.0, 4.0, min.x, min.y, max.x, max.y]),
                    Shape::Polyline(points) => {
                        out.extend([1.0, 2.0 * points.len() as f32]);
                        out.extend(points.iter().flat_map(|p| [p.x, p.y]));
                    }
                    Shape::Text { at, size, text, .. } => {
                        out.extend([5.0, 3.0 + text.chars().count() as f32, at.x, at.y, size]);
                        out.extend(text.chars().map(|c| c as u32 as f32));
                    }
                    _ => out.extend([6.0, 0.0]),
                }
            }
        }
    }
}
